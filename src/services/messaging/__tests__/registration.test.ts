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
import { readChatKeyState } from '../chatKeyRecords';
import { deriveChatKey } from '../chatKeys';
import { createKeyRegistrationNote } from '../keyRegistry';
import { messagingNetworkId } from '../messagingNetwork';
import {
  assertSignedRegistration,
  buildRegistrationGroup,
  type BuiltRegistration,
} from '../registration';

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
const signerKey = deriveChatKey(seedOf(SIGNER.sk), 'ed25519', ME.addr);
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
    const { txn, sgnr } = algosdk.decodeSignedTransaction(blob);
    ledger.unshift({
      id: txn.txID(),
      sender: txn.sender.toString(),
      'auth-addr': sgnr?.toString(),
      'confirmed-round': indexerRound,
      'intra-round-offset': intra,
      'tx-type': 'pay',
      'payment-transaction': {
        amount: Number(txn.payment?.amount),
        receiver: txn.payment?.receiver.toString(),
      },
      note: Buffer.from(txn.note).toString('base64'),
    });
  });
}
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
