/**
 * Publishing a chat key: what the group holds, when one is needed, what it
 * carries, and how its outcome is judged. The fees, the crypto, the signatures
 * and the record reader are real; the network, the wallet and the stored keys
 * are faked. A group counts as landed once it is in the fake ledger.
 */

const mockServe = jest.fn();
const mockRekeyInfo = jest.fn();
const mockParams = jest.fn();
jest.mock('@/services/network', () => {
  const sdk = jest.requireActual<typeof import('algosdk')>('algosdk');
  const get = async (_path: string, query: Record<string, string>) => ({
    body: new TextEncoder().encode(JSON.stringify(await mockServe(query))),
    status: 200,
    headers: {},
  });
  const unused = async () => {
    throw new Error('Not a read');
  };
  const indexer = new sdk.Indexer({ get, post: unused, delete: unused });
  const service = {
    getIndexerClient: () => indexer,
    getAccountRekeyInfo: (...args: unknown[]) => mockRekeyInfo(...args),
    getSuggestedParams: () => mockParams(),
  };
  return { NetworkService: { getInstance: () => service } };
});
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: async (address: string) => ({
      kind: mockRoute(address),
    }),
  },
}));
const mockRoute = jest.fn();
const mockGetPrivateKey = jest.fn();
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getPrivateKey: (id: string) => mockGetPrivateKey(id),
    probeSecretPresenceStrict: async () => true,
  },
}));
const mockGetCurrentWallet = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getCurrentWallet: () => mockGetCurrentWallet() },
}));
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: async () => true,
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

import algosdk from 'algosdk';
import { randomBytes } from 'crypto';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { crypto as platformCrypto } from '@/platform';
import {
  NetworkChangedError,
  setActiveNetworkResolver,
} from '@/services/network/activeNetwork';
import { getNetworkConfig } from '@/services/network/config';
import {
  deriveFalcon,
  signWithEntropy,
} from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import * as groupAssembly from '@/services/transactions/groupAssembly';
import { falconMinimumFee } from '@/services/transactions/pqFees';
import * as walletBuiltGroups from '@/services/transactions/walletBuiltGroups';
import { AppLockSignal } from '@/services/secure/appLockState';
import { runWipeResets } from '@/services/wipe/gate';
import {
  KEY_REGISTRATION_PREFIX_V3,
  readChatKeyRecords,
  readChatKeyState,
} from '../chatKeyRecords';
import { deriveChatKey, recoverPrevious, type RingKey } from '../chatKeys';
import messagingService from '../index';
import { clearMessagingKeyCache, deriveSignatureKey } from '../keyDerivation';
import {
  clearAllKeyLookupCache,
  createKeyRegistrationNote,
  lookupMessagingKey,
  MessagingKeyUnavailableError,
} from '../keyRegistry';
import { messagingNetworkId } from '../messagingNetwork';
import {
  assertSignedRegistration,
  buildRegistrationGroup,
  checkPendingRegistration,
  confirmPendingRegistration,
  dropPendingRegistration,
  holdPendingRegistration,
  type BuiltRegistration,
  type PendingRegistration,
} from '../registration';
import { RegistrationPendingError } from '../types';
import { indexedPayment, signedPayment } from './signedPayment';

const ME = makeAccount('registration:me');
const SIGNER = makeAccount('registration:signer');
const OTHER = makeAccount('registration:other');
const ENTROPY = new Uint8Array(32).fill(9);
const NETWORK = messagingNetworkId();
const genesisHash = new Uint8Array(
  Buffer.from(getNetworkConfig(NETWORK).genesisHash, 'base64')
);
let falconAddress: string;

const seedOf = (sk: Uint8Array) => sk.slice(0, 32);
const myKey = deriveChatKey(seedOf(ME.sk), 'ed25519', ME.addr);
const myOldKey = deriveSignatureKey(ME.sk, ME.addr);
const signerKey = deriveChatKey(seedOf(SIGNER.sk), 'ed25519', ME.addr);
const lostKey = deriveChatKey(seedOf(OTHER.sk), 'ed25519', ME.addr);
const bytes = (value: number) => new Uint8Array(32).fill(value);
const encode = (txn: algosdk.Transaction) =>
  algosdk.bytesToBase64(algosdk.encodeUnsignedTransaction(txn));
const decode = (txn: string) =>
  algosdk.decodeUnsignedTransaction(algosdk.base64ToBytes(txn));
/** What `promise` rejects with. */
const errorOf = (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => Promise.reject(new Error('Expected a refusal')),
    (error: Error) => error
  );

/** Newest first. */
let ledger: Record<string, unknown>[];
let indexerRound: number;
/** Auth addresses on chain, for accounts that are rekeyed. */
let authOf: Record<string, string>;
let activeNetwork: string;

/** Sign a built group as the app would, with the key of `auth`. */
const sign = (built: BuiltRegistration, auth = built.auth) =>
  Promise.all(
    built.transactions.map(async (unsigned) => {
      const txn = decode(unsigned);
      const key = [ME, SIGNER, OTHER].find(({ addr }) => addr === auth);
      return key
        ? algosdk.signTransaction(txn, key.sk).blob
        : signWithEntropy(ENTROPY, txn);
    })
  );
/** Put signed transactions on chain, in one new round. */
function land(signed: Uint8Array[]) {
  indexerRound += 1;
  signed.forEach((blob, intra) => {
    ledger.unshift(indexedPayment(blob, indexerRound, intra));
  });
}
/** Put a registration from an older app version on chain. */
const landV1 = ({ publicKey }: RingKey) =>
  ledger.unshift(
    signedPayment(
      ME.addr,
      ME,
      createKeyRegistrationNote(publicKey),
      ++indexerRound
    )
  );
async function serveLedger(query: Record<string, string>) {
  return {
    'current-round': indexerRound,
    transactions: ledger.filter(({ sender }) => sender === query.address),
  };
}

beforeAll(async () => {
  await runFalconSelfTest();
  falconAddress = deriveFalcon(ENTROPY).address;
});
beforeEach(() => {
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
  walletBuiltGroups.clearWalletBuiltGroups();
  activeNetwork = NETWORK;
  setActiveNetworkResolver(() => activeNetwork);
  ledger = [];
  indexerRound = 100;
  authOf = {};
  mockServe.mockReset().mockImplementation(serveLedger);
  mockRekeyInfo.mockReset().mockImplementation(async (address: string) => ({
    isRekeyed: !!authOf[address],
    authAddress: authOf[address],
  }));
  mockRoute.mockImplementation((address: string) =>
    (authOf[address] ?? address) === falconAddress ? 'falcon' : 'software'
  );
  mockParams.mockReset().mockResolvedValue({
    flatFee: false,
    fee: 0n,
    minFee: 1000n,
    firstValid: 100n,
    lastValid: 1100n,
    genesisID: getNetworkConfig(NETWORK).genesisId,
    genesisHash,
  });
});
afterEach(() => jest.restoreAllMocks());

/** The kinds of account that can register, by who signs for them. */
const SIGNERS = [
  ['an ed25519 account', () => ME.addr, () => ME.addr],
  ['an account rekeyed to ed25519', () => ME.addr, () => SIGNER.addr],
  ['a native post-quantum account', () => falconAddress, () => falconAddress],
  [
    'an account rekeyed to a post-quantum key',
    () => ME.addr,
    () => falconAddress,
  ],
] as const;

type Request = Parameters<typeof buildRegistrationGroup>[0];
const build = (changes: Partial<Request> = {}) =>
  buildRegistrationGroup({
    account: ME.addr,
    auth: ME.addr,
    next: myKey,
    scheme: 'ed25519',
    ...changes,
  });
/** Build for `account`, signed for by `auth`, with the key `auth` gives. */
const buildFor = (account: string, auth: string) => {
  if (auth !== account) authOf[account] = auth;
  const isFalcon = auth === falconAddress;
  const scheme = isFalcon ? 'falcon1024' : 'ed25519';
  const { sk } = auth === ME.addr ? ME : SIGNER;
  const next = deriveChatKey(isFalcon ? ENTROPY : seedOf(sk), scheme, account);
  return build({ account, auth, next, scheme });
};

describe('a registration group', () => {
  let register: jest.SpyInstance;
  const expectRefused = async (building: Promise<unknown>, reason: RegExp) => {
    expect((await errorOf(building)).message).toMatch(reason);
    expect(register).not.toHaveBeenCalled();
  };
  beforeEach(() => {
    register = jest.spyOn(walletBuiltGroups, 'registerWalletBuiltGroup');
  });

  it.each(SIGNERS)(
    'is read back as the current key of %s',
    async (_name, account, auth) => {
      const built = await buildFor(account(), auth());
      land(await sign(built));
      await expect(
        readChatKeyState(account(), { fresh: true })
      ).resolves.toEqual({
        kind: 'current',
        publicKey: algosdk.base64ToBytes(built.pk),
        authAddress: auth(),
        signerKind: auth() === falconAddress ? 'falcon1024' : 'ed25519',
      });
    }
  );

  it('is two zero payments to the account itself, the v1 note first', async () => {
    const built = await build({ prev: signerKey });
    const [v1, v3] = built.transactions.map(decode);
    for (const { sender, payment, firstValid, lastValid } of [v1, v3]) {
      expect(sender.toString()).toBe(ME.addr);
      expect(payment?.receiver.toString()).toBe(ME.addr);
      expect(payment?.amount).toBe(0n);
      expect([firstValid, lastValid]).toEqual([100n, 300n]);
    }
    expect(Buffer.from(v1.note).toString()).toBe(
      createKeyRegistrationNote(myKey.publicKey)
    );
    const [prefix, content] = Buffer.from(v3.note)
      .toString()
      .split(/(?<=v3:)/);
    expect(prefix).toBe('voi-msg-key:v3:');
    expect(JSON.parse(Buffer.from(content, 'base64').toString())).toEqual({
      m: 'ed25519',
      pk: myKey.pk,
      auth: ME.addr,
      prev: { n: expect.any(String), c: expect.any(String) },
    });
    expect(built).toMatchObject({
      networkId: NETWORK,
      account: ME.addr,
      auth: ME.addr,
      pk: myKey.pk,
      fees: 2000n,
      lastValid: 300n,
    });
    const isLive = (now: number) =>
      walletBuiltGroups.isWalletBuiltGroup(built.transactions, NETWORK, now);
    expect(isLive(Date.now() + 4 * 60_000)).toBe(true);
    expect(isLive(Date.now() + 5 * 60_000)).toBe(false);
  });

  it.each(SIGNERS)('pays the flat fees of %s', async (_name, account, auth) => {
    const { transactions, fees } = await buildFor(account(), auth());
    const fee = auth() === falconAddress ? 3000n : 1000n;
    expect(transactions.map((txn) => decode(txn).fee)).toEqual([fee, fee]);
    expect(fees).toBe(2n * fee);
  });

  it.each(SIGNERS)(
    'pays for the signed size of %s when the network charges per byte',
    async (_name, account, auth) => {
      mockParams.mockResolvedValue({ ...(await mockParams()), fee: 10n });
      const built = await buildFor(account(), auth());
      const signed = await sign(built);
      let fees = 0n;
      signed.forEach((blob) => {
        const { txn } = algosdk.decodeSignedTransaction(blob);
        const quote = { minFee: 1000n, perByte: 10n };
        // A Falcon signature varies in length, so its fee is for the longest.
        expect(txn.fee).toBe(
          auth() === falconAddress
            ? falconMinimumFee(txn, quote)
            : 10n * BigInt(blob.length)
        );
        expect(txn.fee).toBeGreaterThanOrEqual(10n * BigInt(blob.length));
        fees += txn.fee;
      });
      expect(built.fees).toBe(fees);
    }
  );

  describe('is not registered when it holds', () => {
    const other = algosdk.decodeAddress(OTHER.addr);
    type Change = (txns: any[]) => void;
    /** Change the finished group, then build it. */
    const buildChanged = (change: (txns: algosdk.Transaction[]) => void) => {
      const { settleGroup } = groupAssembly;
      jest
        .spyOn(groupAssembly, 'settleGroup')
        .mockImplementation((txns, raiseFee) => {
          const isSettled = settleGroup(txns, raiseFee);
          change(txns);
          return isSettled;
        });
      return build();
    };

    it.each<[string, Change]>([
      ['another sender', ([, txn]) => (txn.sender = other)],
      ['another receiver', ([, txn]) => (txn.payment.receiver = other)],
      ['an amount', ([txn]) => (txn.payment.amount = 1n)],
      ['a close-out', ([, txn]) => (txn.payment.closeRemainderTo = other)],
      ['a rekey', ([txn]) => (txn.rekeyTo = other)],
      ['a lease', ([, txn]) => (txn.lease = bytes(7))],
      ['another type', ([, txn]) => (txn.type = 'keyreg')],
      ['another genesis hash', ([, txn]) => (txn.genesisHash = bytes(7))],
      ['a changed v1 note', ([txn]) => (txn.note[20] ^= 1)],
      ['a changed v3 note', ([, txn]) => (txn.note[20] ^= 1)],
      ['the notes the other way round', (txns) => txns.reverse()],
      ['one transaction', (txns) => txns.pop()],
      ['three transactions', (txns) => txns.push(decode(encode(txns[1])))],
    ])('%s', async (_name, change) => {
      await expectRefused(
        buildChanged((txns) => {
          change(txns);
          // The group id is right, so it is not what stops the build.
          groupAssembly.regroup(txns);
        }),
        /^The chat key transactions failed a check/
      );
    });

    it.each<[string, Change]>([
      ['a group id of other contents', ([, txn]) => (txn.fee += 1n)],
      ['a transaction outside the group', ([txn]) => (txn.group = undefined)],
    ])('%s', async (_name, change) => {
      await expectRefused(
        buildChanged(change),
        /^The chat key transactions failed a check/
      );
    });

    it("another network's parameters", async () => {
      mockParams.mockResolvedValue({
        ...(await mockParams()),
        genesisHash: bytes(7),
      });
      await expectRefused(build(), /failed a check/);
    });
  });

  it('is not built while another network is active', async () => {
    activeNetwork = 'algorand-mainnet';
    expect(await errorOf(build())).toBeInstanceOf(NetworkChangedError);
    expect(mockParams).not.toHaveBeenCalled();
  });

  it.each([
    ['the fee is read', mockParams],
    ['the previous key is sealed', undefined],
  ])('is not registered when the network changes while %s', async (_n, at) => {
    const switchNetwork = () => (activeNetwork = 'algorand-mainnet');
    const params = await mockParams();
    if (at) at.mockImplementation(async () => (switchNetwork(), params));
    else
      jest
        .spyOn(platformCrypto, 'getRandomBytes')
        .mockImplementation(
          async (n) => (switchNetwork(), bytes(1).slice(0, n))
        );
    await expectRefused(build({ prev: signerKey }), /^The network changed/);
  });

  it('is not registered when its key is zeroed while the fee is read', async () => {
    const next = { ...myKey, secretKey: myKey.secretKey.slice() };
    const params = await mockParams();
    mockParams.mockImplementation(async () => {
      next.secretKey.fill(0);
      return params;
    });
    await expectRefused(build({ next }), /^Not a usable/);
  });
});

describe('a signed registration', () => {
  let built: BuiltRegistration;
  const expectRefused = (signed: Uint8Array[]) =>
    expect(() => assertSignedRegistration(built, signed)).toThrow(
      /Nothing was sent/
    );
  beforeEach(async () => {
    built = await buildFor(ME.addr, SIGNER.addr);
  });

  it.each(SIGNERS)('is accepted from %s', async (_name, account, auth) => {
    built = await buildFor(account(), auth());
    const signed = await sign(built);
    expect(() => assertSignedRegistration(built, signed)).not.toThrow();
  });

  it('is refused when another key signed either transaction', async () => {
    const [v1, v3] = await sign(built);
    // The account's own key leaves the signer unnamed.
    for (const signer of [OTHER.addr, ME.addr, falconAddress]) {
      const [otherV1, otherV3] = await sign(built, signer);
      expectRefused([otherV1, v3]);
      expectRefused([v1, otherV3]);
    }
  });

  it('is refused when either note changed', async () => {
    const [v1, v3] = await sign(built);
    const [changedV1, changedV3] = await sign({
      ...built,
      transactions: built.transactions.map((unsigned) => {
        const txn = decode(unsigned);
        txn.note[40] ^= 1;
        return encode(txn);
      }),
    });
    expectRefused([changedV1, v3]);
    expectRefused([v1, changedV3]);
  });

  it('is refused in another order, or with one missing or added', async () => {
    const [v1, v3] = await sign(built);
    expectRefused([v3, v1]);
    expectRefused([v1]);
    expectRefused([v1, v3, v3]);
  });

  it('is refused without a signature', async () => {
    const [v1, v3] = await sign(built);
    const { txn, sgnr } = algosdk.decodeSignedTransaction(v3);
    const unsigned = new algosdk.SignedTransaction({ txn, sgnr });
    expectRefused([v1, algosdk.encodeMsgpack(unsigned)]);
  });
});

describe('preparing a registration', () => {
  let register: jest.SpyInstance;
  let secrets: Record<string, Uint8Array>;
  const prepare = (account = ME.addr) =>
    messagingService.prepareRegistration(account);
  const built = async (account?: string) => {
    const prepared = await prepare(account);
    if (prepared.kind !== 'built') throw new Error('Nothing was built');
    return prepared;
  };
  /** Build a registration for ME, put it on chain, and return it. */
  const registerNow = async () => {
    const prepared = await built();
    land(await sign(prepared.built));
    return prepared;
  };
  const expectUnavailable = async () => {
    expect(await errorOf(prepare())).toBeInstanceOf(
      MessagingKeyUnavailableError
    );
    expect(register).not.toHaveBeenCalled();
  };
  /** The chat keys that the one just registered leads to, through the chain. */
  const carriedBy = async (key: RingKey) => {
    const records = await readChatKeyRecords(ME.addr);
    return recoverPrevious([key], records).map(({ pk }) => pk);
  };
  const holds = (types: Record<string, string> = {}) =>
    mockGetCurrentWallet.mockResolvedValue({
      accounts: [
        { id: 'me', address: ME.addr, type: 'rekeyed' },
        { id: 'signer', address: SIGNER.addr, type: 'standard' },
        { id: 'falcon', address: falconAddress, type: 'falcon' },
      ].map((record) => ({ ...record, type: types[record.id] ?? record.type })),
    });
  beforeEach(() => {
    register = jest.spyOn(walletBuiltGroups, 'registerWalletBuiltGroup');
    AppLockSignal.setUnlocked(true);
    clearMessagingKeyCache();
    secrets = { me: ME.sk, signer: SIGNER.sk, falcon: ENTROPY };
    mockGetPrivateKey.mockReset().mockImplementation(async (id: string) => {
      if (!secrets[id]) throw new Error('unreadable');
      return secrets[id].slice();
    });
    holds();
  });

  it.each(SIGNERS)(
    'builds the first one of %s, and none after it landed',
    async (_name, account, auth) => {
      if (auth() !== account()) authOf[account()] = auth();
      const prepared = await built(account());
      expect(prepared).toMatchObject({
        losesPrevious: false,
        built: { account: account(), auth: auth() },
      });
      const signed = await sign(prepared.built);
      assertSignedRegistration(prepared.built, signed);
      land(signed);
      const [v3] = (await readChatKeyRecords(account())).v3;
      expect(v3.m).toBe(auth() === falconAddress ? 'falcon1024' : 'ed25519');
      expect(v3.pk).toBe(prepared.built.pk);
      expect(v3.prev).toBeUndefined();
      register.mockClear();
      await expect(prepare(account())).resolves.toEqual({ kind: 'registered' });
      expect(register).not.toHaveBeenCalled();
    }
  );

  it('carries the key from an older app version', async () => {
    landV1(myOldKey);
    expect(await registerNow()).toMatchObject({
      losesPrevious: false,
      built: { pk: myKey.pk },
    });
    expect(await carriedBy(myKey)).toEqual([myOldKey.pk]);
  });

  it('carries the key from before an upgrade to a post-quantum key', async () => {
    await registerNow();
    authOf[ME.addr] = falconAddress;
    const next = deriveChatKey(ENTROPY, 'falcon1024', ME.addr);
    expect(await registerNow()).toMatchObject({
      losesPrevious: false,
      built: { pk: next.pk, auth: falconAddress },
    });
    expect(await carriedBy(next)).toEqual([myKey.pk]);
  });

  it('builds again after a rekey away and back, and then stops', async () => {
    landV1(myOldKey);
    await registerNow();
    authOf[ME.addr] = SIGNER.addr;
    expect((await registerNow()).built.pk).toBe(signerKey.pk);
    delete authOf[ME.addr];
    expect(await registerNow()).toMatchObject({
      losesPrevious: false,
      built: { pk: myKey.pk, auth: ME.addr },
    });
    // The old key is here too, but the newest one is carried.
    expect((await carriedBy(myKey)).sort()).toEqual(
      [signerKey.pk, myOldKey.pk].sort()
    );
    await expect(prepare()).resolves.toEqual({ kind: 'registered' });
  });

  it('builds when no v3 record vouches for the newest key', async () => {
    landV1(myKey);
    expect(await built()).toMatchObject({
      losesPrevious: false,
      built: { pk: myKey.pk },
    });
  });

  it.each([
    ['the newest key is lost', [lostKey], true, []],
    ['only an older key is here', [myOldKey, lostKey], true, [myOldKey.pk]],
    ['only an older key is lost', [lostKey, myOldKey], false, [myOldKey.pk]],
    [
      'the newest is its own, without a v3 record',
      [signerKey, myOldKey, myKey],
      false,
      [myOldKey.pk],
    ],
  ])(
    'carries the newest key that is here when %s',
    async (_name, registered, losesPrevious, carried) => {
      registered.forEach((key) => landV1(key));
      expect(await registerNow()).toMatchObject({
        losesPrevious,
        carriesPrevious: carried.length > 0,
      });
      expect(await carriedBy(myKey)).toEqual(carried);
    }
  );

  it.each<[string, () => unknown]>([
    ['the records', () => mockServe.mockRejectedValue(new Error('down'))],
    [
      'the auth address',
      () => mockRekeyInfo.mockResolvedValue({ unavailable: true }),
    ],
    [
      "the account's own key",
      () => ((authOf[ME.addr] = SIGNER.addr), delete secrets.me),
    ],
    ['an earlier auth key', () => delete secrets.signer],
  ])('builds nothing when %s cannot be read', async (_name, fail) => {
    authOf[ME.addr] = SIGNER.addr;
    await registerNow();
    delete authOf[ME.addr];
    clearMessagingKeyCache();
    register.mockClear();
    fail();
    await expectUnavailable();
  });

  it('reads the auth address now, and drops a ring from the one before', async () => {
    // The short-lived cache doesn't know of the rekey.
    mockRekeyInfo.mockImplementation(async (_address, _skip, fresh) =>
      fresh ? { isRekeyed: true, authAddress: SIGNER.addr } : {}
    );
    const before = await messagingService.getKeyRing(ME.addr);
    expect((await built()).built).toMatchObject({
      auth: SIGNER.addr,
      pk: signerKey.pk,
    });
    expect(before.revoked).toBe(true);
  });

  it("carries the account's own key when it was imported after the last read", async () => {
    landV1(myOldKey);
    authOf[ME.addr] = SIGNER.addr;
    holds({ me: 'watch' });
    await expect(
      messagingService.getOwnChatKeyStatus(ME.addr)
    ).resolves.toMatchObject({ isReadable: false });
    holds();
    expect((await registerNow()).losesPrevious).toBe(false);
    expect(await carriedBy(signerKey)).toEqual([myOldKey.pk]);
  });

  it('builds nothing when a rekey is seen while the records are read', async () => {
    mockServe.mockImplementationOnce(async (query) => {
      authOf[ME.addr] = SIGNER.addr;
      // The new ring's own read of the records comes after this one.
      void messagingService.getKeyRing(ME.addr);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return serveLedger(query);
    });
    await expectUnavailable();
  });

  it('waits for records that are slower than a ring would wait for', async () => {
    jest.useFakeTimers();
    try {
      mockServe.mockImplementationOnce(async (query) => {
        await new Promise((resolve) => setTimeout(resolve, 14_000));
        return serveLedger(query);
      });
      const preparing = built();
      await jest.advanceTimersByTimeAsync(14_000);
      expect((await preparing).built.pk).toBe(myKey.pk);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not rely on a read of the records that began before it', async () => {
    const { built: first } = await built();
    let answer!: () => void;
    const before = serveLedger({ address: ME.addr });
    mockServe.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      return before;
    });
    const reading = messagingService.getKeyRing(ME.addr, {
      refreshRecords: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    land(await sign(first));
    const preparing = prepare();
    await new Promise((resolve) => setTimeout(resolve, 0));
    answer();
    await reading;
    await expect(preparing).resolves.toEqual({ kind: 'registered' });
  });

  it.each([
    ['the auth address is read', mockRekeyInfo],
    ['the wallet is read', mockGetCurrentWallet],
    ['the auth key is read', mockGetPrivateKey],
    ['the records are read', mockServe],
    ['the fee is read', mockParams],
    ['the previous key is sealed', undefined],
  ] as const)('builds nothing after a lock while %s', async (_name, read) => {
    landV1(myOldKey);
    const lock = () => {
      AppLockSignal.setUnlocked(false);
      clearMessagingKeyCache();
    };
    const target = read ?? jest.mocked(platformCrypto.getRandomBytes);
    const answer = target.getMockImplementation() as (
      ...args: unknown[]
    ) => unknown;
    (target as jest.Mock).mockImplementation(async (...args) => {
      const result = await answer(...args);
      lock();
      return result;
    });
    await errorOf(prepare());
    expect(register).not.toHaveBeenCalled();
  });

  describe('once it was sent', () => {
    const check = () => checkPendingRegistration(ME.addr);
    /** Build one for ME and hold it as sent. */
    const send = async () => {
      const prepared = await built();
      return { ...prepared, pending: holdPendingRegistration(prepared.built) };
    };
    /** Let the indexer reach `lastValid + past`. */
    const reach = (lastValid: bigint, past: number) =>
      (indexerRound = Number(lastValid) + past);
    beforeEach(() => {
      runWipeResets();
      clearAllKeyLookupCache();
    });

    it('waits, with no other one built, until it lands and is recorded', async () => {
      await expect(check()).resolves.toBe('none');
      const { built: sent } = await send();
      register.mockClear();
      await expect(check()).resolves.toBe('waiting');
      expect(await errorOf(prepare())).toBeInstanceOf(RegistrationPendingError);
      expect(register).not.toHaveBeenCalled();

      land(await sign(sent));
      await expect(check()).resolves.toBe('registered');
      // The sources of a lookup are not there, so this is what was recorded.
      await expect(lookupMessagingKey(ME.addr)).resolves.toMatchObject({
        address: ME.addr,
        messagingPublicKey: sent.pk,
        registrationTxId: decode(sent.transactions[0]).txID(),
      });
      await expect(check()).resolves.toBe('none');
      await expect(prepare()).resolves.toEqual({ kind: 'registered' });
    });

    it('is held for its own account only', async () => {
      await send();
      await expect(checkPendingRegistration(OTHER.addr)).resolves.toBe('none');
      await expect(check()).resolves.toBe('waiting');
    });

    it('counts as never landed only past its last valid round', async () => {
      const { built: sent } = await send();
      reach(sent.lastValid, 0);
      await expect(check()).resolves.toBe('waiting');
      reach(sent.lastValid, 1);
      await expect(check()).resolves.toBe('none');
      expect((await built()).built.pk).toBe(sent.pk);
    });

    it('keeps waiting past its last valid round when the records fail', async () => {
      const { built: sent } = await send();
      reach(sent.lastValid, 1);
      mockServe.mockRejectedValue(new Error('down'));
      await expect(check()).resolves.toBe('waiting');
      expect(await errorOf(prepare())).toBeInstanceOf(RegistrationPendingError);
    });

    it('keeps waiting when only one page is past its last valid round', async () => {
      const { built: sent } = await send();
      const pages = [1, 0].map((past, index) => ({
        'current-round': Number(sent.lastValid) + past,
        transactions: [],
        'next-token': index === 0 ? 'next' : undefined,
      }));
      mockServe.mockImplementation(
        async ({ next }: Record<string, string>) => pages[next ? 1 : 0]
      );
      await expect(check()).resolves.toBe('waiting');
    });

    it('has not landed while only an earlier record has its key', async () => {
      await registerNow();
      authOf[ME.addr] = SIGNER.addr;
      await registerNow();
      delete authOf[ME.addr];
      const { built: sent } = await send();
      expect(sent.pk).toBe(myKey.pk);
      await expect(check()).resolves.toBe('waiting');
      land(await sign(sent));
      await expect(check()).resolves.toBe('registered');
    });

    it('is dropped on its own, and by a wipe', async () => {
      const first = await send();
      dropPendingRegistration(first.pending);
      await expect(check()).resolves.toBe('none');

      const second = await send();
      dropPendingRegistration(first.pending);
      await expect(check()).resolves.toBe('waiting');
      expect(() => holdPendingRegistration(second.built)).toThrow(
        RegistrationPendingError
      );
      runWipeResets();
      await expect(check()).resolves.toBe('none');
    });

    it('gives the state after the read when it was settled meanwhile', async () => {
      const { pending } = await send();
      mockServe.mockImplementationOnce(async (query) => {
        dropPendingRegistration(pending);
        return serveLedger(query);
      });
      await expect(check()).resolves.toBe('none');
    });
  });

  describe("the account's own status", () => {
    const status = (account = ME.addr) =>
      messagingService.getOwnChatKeyStatus(account);
    const expectUnknown = async () =>
      expect(await errorOf(status())).toBeInstanceOf(
        MessagingKeyUnavailableError
      );
    const FINE = { isReadable: true, isRekeyed: false, authChanged: false };
    beforeEach(() => {
      runWipeResets();
      clearAllKeyLookupCache();
    });
    afterEach(runWipeResets);

    it('offers to republish after a newer v3 alone changes the key and recognizes the repair', async () => {
      await registerNow();
      const note =
        KEY_REGISTRATION_PREFIX_V3 +
        Buffer.from(
          JSON.stringify({
            m: 'ed25519',
            pk: lostKey.pk,
            auth: ME.addr,
          })
        ).toString('base64');
      ledger.unshift(signedPayment(ME.addr, ME, note, ++indexerRound));
      expect(await readChatKeyState(ME.addr, { fresh: true })).toMatchObject({
        kind: 'current',
        publicKey: lostKey.publicKey,
      });
      expect(await status()).toMatchObject({ kind: 'out-of-date' });
      const repair = (await built()).built;
      const pending = holdPendingRegistration(repair);
      expect(await checkPendingRegistration(ME.addr)).toBe('waiting');
      const signed = await sign(repair);
      land(signed);
      expect(await checkPendingRegistration(pending.account)).toBe(
        'registered'
      );
      await messagingService.waitForRegistration(repair);
      expect(await status()).toEqual({ ...FINE, kind: 'current' });
      expect(await prepare()).toEqual({ kind: 'registered' });
    });

    it('is none before any registration', async () => {
      await expect(status()).resolves.toEqual({ kind: 'none' });
      authOf[ME.addr] = falconAddress;
      await expect(status()).resolves.toEqual({ kind: 'none' });
    });

    it.each(SIGNERS)(
      'is current, and readable, once %s registered',
      async (_name, account, auth) => {
        const isRekeyed = auth() !== account();
        if (isRekeyed) authOf[account()] = auth();
        land(await sign((await built(account())).built));
        await expect(status(account())).resolves.toEqual({
          ...FINE,
          kind: 'current',
          isRekeyed,
        });
      }
    );

    it.each([
      ['as it was', undefined, FINE],
      [
        'rekeyed since',
        SIGNER,
        { isReadable: true, isRekeyed: true, authChanged: true },
      ],
    ])('is v1-only for an account %s', async (_name, signer, flags) => {
      landV1(myOldKey);
      if (signer) authOf[ME.addr] = signer.addr;
      await expect(status()).resolves.toEqual({ kind: 'v1-only', ...flags });
    });

    it('is not readable when the newest key is from elsewhere', async () => {
      landV1(myOldKey);
      landV1(lostKey);
      await expect(status()).resolves.toEqual({
        ...FINE,
        kind: 'v1-only',
        isReadable: false,
      });
    });

    it("is not readable when the account's own key was removed", async () => {
      landV1(myOldKey);
      authOf[ME.addr] = SIGNER.addr;
      holds({ me: 'watch' });
      await expect(status()).resolves.toMatchObject({
        kind: 'v1-only',
        isReadable: false,
      });
    });

    it('goes out of date with a rekey, and back with a registration', async () => {
      await registerNow();
      authOf[ME.addr] = SIGNER.addr;
      await expect(status()).resolves.toEqual({
        kind: 'out-of-date',
        isReadable: true,
        isRekeyed: true,
        authChanged: true,
      });
      await registerNow();
      await expect(status()).resolves.toEqual({
        kind: 'current',
        isReadable: true,
        isRekeyed: true,
        authChanged: false,
      });
      // The key of the first record fits again, but it is not the newest.
      delete authOf[ME.addr];
      await expect(status()).resolves.toEqual({
        kind: 'out-of-date',
        isReadable: true,
        isRekeyed: false,
        authChanged: true,
      });
      await registerNow();
      await expect(status()).resolves.toEqual({ ...FINE, kind: 'current' });
    });

    it.each([
      ['its own key', undefined, { isRekeyed: false, authChanged: false }],
      ['another key', SIGNER, { isRekeyed: true, authChanged: true }],
    ])(
      'is out of date after an older app registered, when %s signs',
      async (_name, signer, flags) => {
        if (signer) authOf[ME.addr] = signer.addr;
        await registerNow();
        // It came from the account's own key, whoever signs.
        landV1(myOldKey);
        await expect(status()).resolves.toEqual({
          kind: 'out-of-date',
          isReadable: true,
          ...flags,
        });
      }
    );

    describe('with a key that should be here but cannot be read', () => {
      beforeEach(() => {
        authOf[ME.addr] = SIGNER.addr;
        delete secrets.me;
      });

      it('is not known when that may be the newest one', async () => {
        landV1(myOldKey);
        await expectUnknown();
      });

      it('is readable when the newest one is held', async () => {
        landV1(myOldKey);
        landV1(signerKey);
        await expect(status()).resolves.toMatchObject({
          kind: 'v1-only',
          isReadable: true,
        });
      });
    });

    it.each<[string, () => unknown]>([
      ['the records', () => mockServe.mockRejectedValue(new Error('down'))],
      [
        'the auth address',
        () => mockRekeyInfo.mockResolvedValue({ unavailable: true }),
      ],
      ['the auth key', () => delete secrets.me],
      [
        'a key zeroed by a lock',
        () =>
          mockServe.mockImplementation(async (query) => {
            clearMessagingKeyCache();
            return serveLedger(query);
          }),
      ],
    ])('is not known without %s', async (_name, fail) => {
      await registerNow();
      clearMessagingKeyCache();
      fail();
      await expectUnknown();
    });

    it('comes from one read of the records, and the auth address now', async () => {
      await registerNow();
      clearMessagingKeyCache();
      mockServe.mockClear();
      mockRekeyInfo.mockImplementation(async (_address, _skip, fresh) =>
        fresh ? { isRekeyed: true, authAddress: SIGNER.addr } : {}
      );
      await expect(status()).resolves.toMatchObject({ kind: 'out-of-date' });
      expect(mockServe).toHaveBeenCalledTimes(1);
    });

    describe('after a registration was sent', () => {
      const WAITING = { kind: 'waiting' };
      let sent: BuiltRegistration;
      let pending: PendingRegistration;
      const confirm = () => confirmPendingRegistration(pending, 'TX');
      beforeEach(async () => {
        landV1(myOldKey);
        sent = (await built()).built;
        pending = holdPendingRegistration(sent);
      });

      it.each(['sent', 'confirmed'])(
        'waits while the records do not show the one that was %s',
        async (state) => {
          if (state === 'confirmed') confirm();
          await expect(status()).resolves.toEqual(WAITING);
          land(await sign(sent));
          mockServe.mockClear();
          await expect(status()).resolves.toEqual({ ...FINE, kind: 'current' });
          expect(mockServe).toHaveBeenCalledTimes(1);
          // It is settled, so a later one from elsewhere isn't waited for.
          landV1(myOldKey);
          await expect(status()).resolves.toMatchObject({
            kind: 'out-of-date',
          });
        }
      );

      it('a confirmed one is recorded, and no longer holds up another', async () => {
        confirm();
        await expect(checkPendingRegistration(ME.addr)).resolves.toBe('none');
        await expect(lookupMessagingKey(ME.addr)).resolves.toMatchObject({
          messagingPublicKey: sent.pk,
          registrationTxId: 'TX',
        });
        runWipeResets();
        await expect(status()).resolves.toMatchObject({ kind: 'v1-only' });
      });

      it('no other is built until the records show a confirmed one', async () => {
        confirm();
        register.mockClear();
        await expect(prepare()).rejects.toThrow(RegistrationPendingError);
        expect(register).not.toHaveBeenCalled();
        land(await sign(sent));
        await expect(prepare()).resolves.toEqual({ kind: 'registered' });
      });

      it('stops waiting past its last valid round', async () => {
        indexerRound = Number(sent.lastValid) + 1;
        await expect(status()).resolves.toMatchObject({ kind: 'v1-only' });
      });

      it('is not known while the records cannot be read', async () => {
        mockServe.mockRejectedValue(new Error('down'));
        await expectUnknown();
      });

      it('is read again when the registration ended during the read', async () => {
        mockServe.mockImplementationOnce(async (query) => {
          const before = await serveLedger(query);
          land(await sign(sent));
          await checkPendingRegistration(ME.addr);
          return before;
        });
        await expect(status()).resolves.toEqual({ ...FINE, kind: 'current' });
      });

      it("another account's does not count", async () => {
        await expect(status(falconAddress)).resolves.toEqual({ kind: 'none' });
      });
    });
  });

  describe('after it is confirmed', () => {
    let sent: BuiltRegistration;
    const wait = () => messagingService.waitForRegistration(sent);
    const registeredKeys = async () => [
      ...(await messagingService.getKeyRing(ME.addr)).registered,
    ];
    beforeEach(async () => {
      sent = (await built()).built;
      expect(await registeredKeys()).toEqual([]);
      mockServe.mockClear();
      jest.useFakeTimers();
    });
    afterEach(() => jest.useRealTimers());

    it('the records are read every 2 s, and then into the key ring', async () => {
      const signed = await sign(sent);
      const waiting = wait();
      await jest.advanceTimersByTimeAsync(3_000);
      expect(mockServe).toHaveBeenCalledTimes(2);
      land(signed);
      await jest.advanceTimersByTimeAsync(1_000);
      await waiting;
      expect(mockServe).toHaveBeenCalledTimes(4);
      expect(await registeredKeys()).toEqual([sent.pk]);
      expect(mockServe).toHaveBeenCalledTimes(4);
    });

    it.each<[string, () => unknown]>([
      ['do not show it', () => {}],
      ['fail', () => mockServe.mockRejectedValue(new Error('down'))],
      ['never come', () => mockServe.mockReturnValue(new Promise(() => {}))],
    ])('the wait ends after 10 s when the records %s', async (_name, fail) => {
      fail();
      const ended = jest.fn();
      void wait().then(ended);
      await jest.advanceTimersByTimeAsync(7_900);
      expect(ended).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(2_200);
      expect(ended).toHaveBeenCalledTimes(1);
    });

    it('the wait ends when the app locks', async () => {
      const waiting = wait();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(mockServe).toHaveBeenCalledTimes(1);
      AppLockSignal.setUnlocked(false);
      clearMessagingKeyCache();
      await jest.advanceTimersByTimeAsync(1_000);
      await waiting;
      expect(mockServe).toHaveBeenCalledTimes(1);
    });
  });
});
