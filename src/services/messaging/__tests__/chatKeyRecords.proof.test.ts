import { randomBytes } from 'crypto';
import nacl from 'tweetnacl';
import { encodeBase64 } from 'tweetnacl-util';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { crypto as platformCrypto } from '@/platform';
import { runWipeResets } from '@/services/wipe/gate';
import { AccountType } from '@/types/wallet';
import * as readiness from '@/services/secure/falcon/falconReady';
import registrations from './fixtures/registrations.json';
import * as ed25519 from '@/utils/ed25519';
import {
  readChatKeyState,
  KEY_REGISTRATION_PREFIX_V3,
} from '../chatKeyRecords';
import messagingService from '../index';
import {
  createKeyRegistrationNote,
  MessagingKeyUnavailableError,
} from '../keyRegistry';
import { decodePayment, programRecords, signedPayment } from './signedPayment';

const mockSearch = jest.fn();
const mockAuth = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getIndexerClient: () => ({
        searchForTransactions: () => ({
          address: (address: string) => ({
            addressRole: jest.fn().mockReturnThis(),
            notePrefix: jest.fn().mockReturnThis(),
            limit: jest.fn().mockReturnThis(),
            do: async () => ({
              transactions: mockSearch(address),
              currentRound: 100n,
            }),
          }),
        }),
      }),
      getAccountRekeyInfo: (...args: unknown[]) => mockAuth(...args),
    }),
  },
}));
const mockSubmit = jest.fn();
jest.mock('@/services/transactions', () => ({
  TransactionService: {
    sendTransaction: (...args: unknown[]) => mockSubmit(...args),
  },
}));
jest.mock('@/services/transactions/pqFees', () => ({}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({}));
const mockWallet = jest.fn();
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getCurrentWallet: () => mockWallet() },
}));
jest.mock('@/services/supabase', () => ({ getSupabaseClient: () => null }));

const me = makeAccount('records:me');
const contact = makeAccount('records:contact');
const signer = makeAccount('records:signer');
const key = nacl.box.keyPair.fromSecretKey(
  new Uint8Array(32).fill(5)
).publicKey;
const v1 = createKeyRegistrationNote(key);
const v3 =
  KEY_REGISTRATION_PREFIX_V3 +
  encodeBase64(
    new TextEncoder().encode(
      JSON.stringify({
        m: 'falcon1024',
        pk: encodeBase64(key),
        auth: contact.addr,
      })
    )
  );
const myPayment = signedPayment(me.addr, me, v1);
const theirPayment = signedPayment(contact.addr, contact, v1);
const mine = decodePayment(myPayment);
const theirs = decodePayment(theirPayment);
const read = () => readChatKeyState(contact.addr, { fresh: true });
const send = () =>
  messagingService.sendMessage({
    senderAddress: me.addr,
    recipientAddress: contact.addr,
    content: 'hello',
    maxFee: 1000n,
  });

beforeEach(() => {
  runWipeResets();
  jest
    .spyOn(platformCrypto, 'getRandomBytes')
    .mockImplementation(async (n) => new Uint8Array(randomBytes(n)));
  mockWallet.mockResolvedValue({
    accounts: [{ id: 'me', address: me.addr, type: AccountType.STANDARD }],
  });
  mockSubmit.mockResolvedValue({ txId: 'TX', confirmed: true });
  mockAuth.mockReset().mockResolvedValue({ isRekeyed: false });
  mockSearch.mockImplementation((address: string) =>
    address === me.addr ? [mine] : [theirs]
  );
});
afterEach(() => jest.restoreAllMocks());

function expectNothingBuilt() {
  expect(platformCrypto.getRandomBytes).not.toHaveBeenCalled();
  expect(mockSubmit).not.toHaveBeenCalled();
}

it('refuses a forged v3 registration before encryption', async () => {
  const forged = decodePayment(signedPayment(contact.addr, signer, v3, 2));
  forged.authAddr = undefined;
  mockSearch.mockImplementation((address: string) =>
    address === me.addr ? [mine] : [forged, theirs]
  );
  await expect(send()).rejects.toBeInstanceOf(MessagingKeyUnavailableError);
  expectNothingBuilt();
});

it('checks only the matching v3 and reports the signature kind even if the note names another', async () => {
  const verify = jest.spyOn(ed25519, 'verifyEd25519');
  const current = decodePayment(signedPayment(contact.addr, contact, v3, 2));
  mockSearch.mockReturnValue([current, theirs]);
  await expect(read()).resolves.toMatchObject({
    kind: 'current',
    signerKind: 'ed25519',
  });
  expect(verify).toHaveBeenCalledTimes(1);
  expect(verify.mock.calls[0][1]).toEqual(current.signature!.sig);
});

it('verifies both self-signed v1 keys and sends while the node is down', async () => {
  mockAuth.mockRejectedValue(new Error('offline'));
  const verify = jest.spyOn(ed25519, 'verifyEd25519');
  // Nothing is built here, so the send ends with this call.
  mockSubmit.mockRejectedValueOnce(new Error('end of the test'));
  await expect(send()).rejects.toThrow('end of the test');
  expect(verify).toHaveBeenCalledTimes(2);
  expect(mockAuth).not.toHaveBeenCalled();
  expect(mockSubmit).toHaveBeenCalledTimes(1);
});

it('requires the current signing address for a v1 signed by another key', async () => {
  const rekeyed = decodePayment(signedPayment(contact.addr, signer, v1, 2));
  mockSearch.mockImplementation((address: string) =>
    address === me.addr ? [mine] : [rekeyed, theirs]
  );
  await expect(read()).resolves.toEqual({ kind: 'out-of-date' });
  await expect(send()).rejects.toMatchObject({
    name: 'ChatKeyOutOfDateError',
    party: 'recipient',
  });
  expectNothingBuilt();
  mockAuth.mockResolvedValue({ isRekeyed: true, authAddress: signer.addr });
  await expect(read()).resolves.toEqual({ kind: 'v1-only', publicKey: key });
  expect(mockAuth).toHaveBeenLastCalledWith(contact.addr, true, true);
});

it.each(['sender', 'recipient'])(
  'refuses an unchecked %s before encryption',
  async (party) => {
    const address = party === 'sender' ? me.addr : contact.addr;
    mockSearch.mockImplementation((who: string) => {
      const txn = who === me.addr ? mine : theirs;
      if (who !== address) return [txn];
      const raw = who === me.addr ? myPayment : theirPayment;
      return [decodePayment({ ...raw, signature: undefined })];
    });
    await expect(send()).rejects.toMatchObject({
      name: 'ChatKeyUncheckedError',
      party,
    });
    expectNothingBuilt();
  }
);

it('reports a device without Falcon and keeps the direct message error', async () => {
  const native = registrations
    .filter((tx) => tx.signature.pqsig && !tx['auth-addr'])
    .map(decodePayment);
  const recipientAddress = native[0].sender;
  mockSearch.mockImplementation((who: string) =>
    who === me.addr ? [mine] : native
  );
  jest.spyOn(readiness, 'whenFalconReady').mockResolvedValue(false);
  await expect(
    messagingService.sendMessage({
      senderAddress: me.addr,
      recipientAddress,
      content: 'hello',
      maxFee: 1000n,
    })
  ).rejects.toMatchObject({
    name: 'ChatKeyUncheckedError',
    party: 'recipient',
  });
  expectNothingBuilt();
  await expect(
    readChatKeyState(recipientAddress, { fresh: true })
  ).resolves.toEqual({
    kind: 'unchecked',
    reason: 'falcon',
  });

  // Another device might still check the Falcon one, so it decides.
  const older = native.map((tx) =>
    Object.assign(Object.create(tx), {
      signature: undefined,
      confirmedRound: tx.confirmedRound! - 1n,
    })
  );
  mockSearch.mockReturnValue([...native, ...older]);
  await expect(
    readChatKeyState(recipientAddress, { fresh: true })
  ).resolves.toEqual({ kind: 'unchecked', reason: 'falcon' });
});

it('caches a passed check across reads until a wipe', async () => {
  const verify = jest.spyOn(ed25519, 'verifyEd25519');
  await read();
  await read();
  expect(verify).toHaveBeenCalledTimes(1);
  runWipeResets();
  await read();
  expect(verify).toHaveBeenCalledTimes(2);
});

it('retries a failed check for the same transaction and signer', async () => {
  const verify = jest.spyOn(ed25519, 'verifyEd25519');
  const bad = decodePayment(signedPayment(contact.addr, contact, v1));
  bad.signature!.sig![0] ^= 1;
  mockSearch.mockReturnValueOnce([bad]);
  await expect(read()).rejects.toBeInstanceOf(MessagingKeyUnavailableError);
  await expect(read()).resolves.toMatchObject({ kind: 'v1-only' });
  expect(verify).toHaveBeenCalledTimes(2);
});

it('checks the fields and round again for a cached transaction ID', async () => {
  await read();
  for (const changes of [{ fee: 1234n }, { confirmedRound: 999n }]) {
    mockSearch.mockReturnValueOnce([
      Object.assign(decodePayment(theirPayment), changes),
    ]);
    await expect(read()).rejects.toBeInstanceOf(MessagingKeyUnavailableError);
  }
});

it('does not reuse a cached proof for another signer', async () => {
  await read();
  mockAuth.mockResolvedValue({ isRekeyed: true, authAddress: signer.addr });
  mockSearch.mockReturnValue([
    decodePayment({ ...theirPayment, 'auth-addr': signer.addr }),
  ]);
  await expect(read()).rejects.toBeInstanceOf(MessagingKeyUnavailableError);
});

it.each(['v1', 'v3'])(
  'marks low-order %s chat keys out of date including alternate encodings',
  async (version) => {
    for (const u of [
      0n,
      1n,
      (1n << 255n) - 20n,
      (1n << 255n) - 19n,
      (1n << 255n) - 18n,
      1n << 255n,
    ]) {
      const weak = Uint8Array.from({ length: 32 }, (_, i) =>
        Number((u >> BigInt(8 * i)) & 255n)
      );
      const tx = decodePayment(
        signedPayment(contact.addr, contact, createKeyRegistrationNote(weak))
      );
      const proof =
        KEY_REGISTRATION_PREFIX_V3 +
        Buffer.from(
          JSON.stringify({
            m: 'ed25519',
            pk: encodeBase64(weak),
            auth: contact.addr,
          })
        ).toString('base64');
      mockSearch.mockReturnValue(
        version === 'v1'
          ? [tx]
          : [decodePayment(signedPayment(contact.addr, contact, proof, 2)), tx]
      );
      await expect(read()).resolves.toEqual({ kind: 'out-of-date' });
    }
  }
);

it('passes over program-signed v1 and v3 records with matching and different keys', async () => {
  const current = decodePayment(signedPayment(contact.addr, contact, v3, 2));
  const programs = programRecords(
    contact,
    encodeBase64(key),
    encodeBase64(new Uint8Array(32).fill(8))
  );
  for (const tx of programs)
    expect(tx.signature?.logicsig?.signature).toHaveLength(64);
  for (const tx of programs) {
    mockSearch.mockReturnValue([tx, current, theirs]);
    await expect(read()).resolves.toMatchObject({
      kind: 'current',
      publicKey: key,
    });
  }
  mockSearch.mockReturnValue(programs);
  await expect(read()).resolves.toEqual({
    kind: 'unchecked',
    reason: 'unsupported',
  });
});

it('passes over a v3 naming the current signer when another signer signed it', async () => {
  const current = decodePayment(signedPayment(contact.addr, contact, v3, 2));
  const other = decodePayment(signedPayment(contact.addr, signer, v3, 3));
  mockSearch.mockReturnValue([other, current, theirs]);
  await expect(read()).resolves.toMatchObject({
    kind: 'current',
    publicKey: key,
  });
  other.authAddr = undefined;
  await expect(read()).resolves.toMatchObject({
    kind: 'current',
    publicKey: key,
  });
});

it('counts only a newer v1 payment verified against the current v3 signer', async () => {
  const current = decodePayment(signedPayment(contact.addr, contact, v3, 2));
  const note = createKeyRegistrationNote(
    nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(33)).publicKey
  );
  const newer = decodePayment(signedPayment(contact.addr, signer, note, 3));
  mockSearch.mockReturnValue([newer, current, theirs]);
  await expect(read()).resolves.toMatchObject({
    kind: 'current',
    publicKey: key,
  });
  mockAuth.mockResolvedValueOnce({ isRekeyed: true, authAddress: signer.addr });
  await expect(read()).resolves.toEqual({ kind: 'out-of-date' });
  newer.authAddr = undefined;
  await expect(read()).resolves.toMatchObject({
    kind: 'current',
    publicKey: key,
  });
  newer.signature = undefined;
  await expect(read()).resolves.toMatchObject({
    kind: 'current',
    publicKey: key,
  });
  mockSearch.mockReturnValue([
    decodePayment(signedPayment(contact.addr, contact, note, 3)),
    current,
    theirs,
  ]);
  await expect(read()).resolves.toEqual({ kind: 'out-of-date' });
});

it('lets the newest valid v1 restore the key after a different v1', async () => {
  const current = decodePayment(signedPayment(contact.addr, contact, v3, 2));
  const other = createKeyRegistrationNote(new Uint8Array(32).fill(9));
  const changed = decodePayment(signedPayment(contact.addr, contact, other, 3));
  const restored = decodePayment(signedPayment(contact.addr, contact, v1, 4));
  mockSearch.mockReturnValue([restored, changed, current]);
  expect(await read()).toMatchObject({ kind: 'current', publicKey: key });
  restored.signature!.sig![0] ^= 1;
  expect(await read()).toEqual({ kind: 'out-of-date' });
});
