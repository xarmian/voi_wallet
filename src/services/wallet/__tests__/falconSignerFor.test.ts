// The post-quantum signer an account upgrades to: a FALCON record derived from
// the first 32 bytes of the account's own ed25519 key (its phrase's entropy),
// created through the journaled create with the account it came from, a
// label that names it, and the account's backup verification. A key that
// isn't the account's refuses before anything is written, every copy of the
// key and the entropy is zeroed, and a retried upgrade reuses the record it
// made.
//
// SECURITY NOTE: throwaway keys only; storage is an in-memory Map.

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  return {
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: jest.fn(async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        mockSecure.set(k, v);
      }),
      deleteItem: jest.fn(async (k: string) => {
        mockSecure.delete(k);
      }),
      getItemWithAuth: jest.fn(async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null
      ),
      setItemWithAuth: jest.fn(async (k: string, v: string) => {
        mockSecure.set(k, v);
      }),
    },
    storage: {
      getItem: jest.fn(async (k: string) =>
        mockKv.has(k) ? mockKv.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        mockKv.set(k, v);
      }),
      removeItem: jest.fn(async (k: string) => {
        mockKv.delete(k);
      }),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach((k) => mockKv.delete(k));
      }),
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'falcon-signer-for-device' },
  };
});
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
const mockRekeyInfo = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: (...args: unknown[]) => mockRekeyInfo(...args),
    }),
  },
}));
// The restore's module imports the transaction service for the upgrade only.
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/services/notifications/subscribePass', () => ({
  invalidateAccountSubscribePasses: jest.fn(),
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { clearSessionSecurity } from '@/services/secure/sessionTeardown';
import * as falconKeys from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import {
  AccountType,
  FalconAccountMetadata,
  StandardAccountMetadata,
  Wallet,
} from '@/types/wallet';
import { MultiAccountWalletService as Service } from '../index';
import { falconSlotIsEmpty, holdsUsableFalconKey } from '../ownKeyCustody';
import { restorePostQuantumSigner } from '../postQuantumUpgrade';
import {
  POST_QUANTUM_REPAIR_CHANGED_COPY,
  POST_QUANTUM_REPAIR_LOCKED_COPY,
  POST_QUANTUM_REPAIR_NOT_ADDED_COPY,
  POST_QUANTUM_REPAIR_RECORD_INCOMPLETE_COPY,
  POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY,
  POST_QUANTUM_REPAIR_SLOT_OCCUPIED_COPY,
  POST_QUANTUM_REPAIR_UNCONFIRMED_COPY,
  POST_QUANTUM_REPAIR_WATCH_CHANGED_COPY,
  POST_QUANTUM_REPAIR_WATCH_KEPT_COPY,
  POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY,
  PostQuantumRefusedError,
  PostQuantumRepairUnconfirmedError,
} from '@/services/secure/falcon/postQuantum';
import { WriteOutcomeUnknownError } from '@/services/secure/boundedWrites';
import { NetworkId } from '@/types/network';

const WALLET_KEY = 'voi_wallet_metadata';
const SECRET_PREFIX = 'voi_account_secret_';

const internals = AccountSecureStorage as unknown as {
  decryptPrivateKey(encrypted: string): Promise<Uint8Array>;
  tryDecryptV2Blobs(...args: unknown[]): Promise<Uint8Array | undefined>;
  scheduleV2UpgradeAfterStore(ids: string[]): void;
  metadataKey(accountId: string): string;
  saveSecret(accountId: string, ...rest: unknown[]): Promise<void>;
};

/**
 * The key-slot write for `id` lands something that isn't a key payload, as a
 * slot taken by another writer would read; every other write is the real one.
 */
function slotWriteLandsOther(id: string) {
  const real = internals.saveSecret.bind(AccountSecureStorage);
  return jest
    .spyOn(internals, 'saveSecret')
    .mockImplementation(async (accountId, ...rest) => {
      if (accountId !== id) return real(accountId, ...rest);
      mockSecure.set(`${SECRET_PREFIX}${accountId}`, 'not this key');
    });
}

const wallet = (): Wallet => JSON.parse(mockKv.get(WALLET_KEY)!) as Wallet;
const falconRecords = () =>
  wallet().accounts.filter(
    (a): a is FalconAccountMetadata => a.type === AccountType.FALCON
  );

async function storedKey(id: string): Promise<Uint8Array> {
  const payload = JSON.parse(mockSecure.get(`${SECRET_PREFIX}${id}`)!) as {
    encryptedPrivateKey: string;
  };
  return internals.decryptPrivateKey(payload.encryptedPrivateKey);
}

/** A standard account with a known key, imported through the real path. */
async function standardAccount(
  overrides: { label?: string; backupVerified?: boolean } = {}
): Promise<{ account: StandardAccountMetadata; sk: Uint8Array }> {
  const kp = algosdk.generateAccount();
  const account = await Service.importStandardAccount({
    type: AccountType.STANDARD,
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    label: overrides.label ?? 'Savings',
    backupVerified: overrides.backupVerified ?? false,
  });
  return { account, sk: kp.sk };
}

/** A refusal made before any write: its own type, with this copy. */
async function refusedWith(attempt: Promise<unknown>, copy: string) {
  const error = await attempt.then(
    () => {
      throw new Error('it was not refused');
    },
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(PostQuantumRefusedError);
  expect((error as Error).message).toBe(copy);
}

function expectedFalcon(sk: Uint8Array) {
  return falconKeys.deriveFalcon(sk.slice(0, 32));
}

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

beforeEach(() => {
  mockSecure.clear();
  mockKv.clear();
  clearSessionSecurity();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(true);
  jest
    .spyOn(internals, 'scheduleV2UpgradeAfterStore')
    .mockImplementation(() => {});
  jest
    .spyOn(AccountSecureStorage, 'migrateAccountToV2')
    .mockResolvedValue(undefined as never);
  SessionKeyVault.set('123456', 'pin');
});

afterEach(() => {
  jest.restoreAllMocks();
  falconKeys.falconSelfTestHooks.record(true);
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
});

it('importFalconAccountFromMnemonic resolves with the stored account when journal finishing fails', async () => {
  const mnemonic = algosdk.secretKeyToMnemonic(algosdk.generateAccount().sk);
  jest
    .spyOn(AccountSecureStorage, 'commitPendingCreate')
    .mockRejectedValueOnce(new Error('journal commit failed'));
  const rollback = jest.spyOn(
    AccountSecureStorage,
    'deleteAccountIfAttemptMatches'
  );

  const { account } = await Service.importFalconAccountFromMnemonic({
    mnemonic,
  });

  expect(falconRecords()).toEqual([account]);
  expect(mockSecure.has(`${SECRET_PREFIX}${account.id}`)).toBe(true);
  expect(rollback).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledWith(
    'Account stored but its create journal could not be finished:',
    'journal commit failed'
  );
  expect(internals.scheduleV2UpgradeAfterStore).not.toHaveBeenCalled();
  await expect(holdsUsableFalconKey(account)).resolves.toBe(true);
});

describe('createFalconSignerFor', () => {
  it("creates the record for the key derived from the account's own entropy", async () => {
    const { account: source, sk } = await standardAccount({
      label: 'Savings',
      backupVerified: true,
    });
    const derived = expectedFalcon(sk);

    const { account, created } = await Service.createFalconSignerFor(source.id);

    expect(created).toBe(true);
    expect(account).toMatchObject({
      type: AccountType.FALCON,
      address: derived.address,
      salt: derived.salt,
      scheme: 'f1',
      derivedFrom: { accountId: source.id, address: source.address },
      label: 'Savings · post-quantum key',
      backupVerified: true,
    });
    expect(falconRecords()).toEqual([
      expect.objectContaining({
        id: account.id,
        address: derived.address,
        // The derived Falcon public key is kept on the record.
        falconPublicKey: Buffer.from(derived.publicKey).toString('hex'),
      }),
    ]);
    // The slot holds exactly the account's 32 bytes of entropy.
    const key = await storedKey(account.id);
    try {
      expect(key).toHaveLength(32);
      expect(Buffer.from(key).equals(Buffer.from(sk.slice(0, 32)))).toBe(true);
    } finally {
      key.fill(0);
    }
    await expect(holdsUsableFalconKey(account)).resolves.toBe(true);
  });

  it('copies an unverified backup as unverified, and names an unlabelled account by its address', async () => {
    const { account: source } = await standardAccount({
      backupVerified: false,
    });
    await Service.updateAccountMetadata({ id: source.id, label: '' });

    const { account } = await Service.createFalconSignerFor(source.id);

    expect(account.backupVerified).toBe(false);
    expect(account.label).toBe(
      `${source.address.slice(0, 6)}...${source.address.slice(-4)} · post-quantum key`
    );
  });

  it('zeroes the key it read and every entropy copy', async () => {
    const { account: source } = await standardAccount();
    const read = jest.spyOn(AccountSecureStorage, 'getPrivateKey');
    const real = falconKeys.deriveFalcon;
    const entropies: Uint8Array[] = [];
    jest.spyOn(falconKeys, 'deriveFalcon').mockImplementation((entropy) => {
      entropies.push(entropy);
      return real(entropy);
    });

    await Service.createFalconSignerFor(source.id);

    expect(read).toHaveBeenCalledWith(source.id, undefined);
    const key = await read.mock.results[0].value;
    expect(key).toHaveLength(64);
    expect(key.every((b: number) => b === 0)).toBe(true);
    expect(entropies.length).toBeGreaterThan(0);
    for (const entropy of entropies) {
      expect(entropy.every((b) => b === 0)).toBe(true);
    }
  });

  it("refuses a key that isn't the account's before anything is written", async () => {
    const { account: source } = await standardAccount();
    const other = algosdk.generateAccount();
    jest
      .spyOn(AccountSecureStorage, 'getPrivateKey')
      .mockResolvedValue(other.sk.slice());
    const create = jest.spyOn(AccountSecureStorage, 'storeAccountForCreation');

    await expect(Service.createFalconSignerFor(source.id)).rejects.toThrow();

    expect(create).not.toHaveBeenCalled();
    expect(falconRecords()).toEqual([]);
  });

  it('a retried upgrade reuses the record it made', async () => {
    const { account: source } = await standardAccount();
    const first = await Service.createFalconSignerFor(source.id);
    const create = jest.spyOn(AccountSecureStorage, 'storeAccountForCreation');

    const second = await Service.createFalconSignerFor(source.id);

    expect(second.created).toBe(false);
    expect(second.account.id).toBe(first.account.id);
    expect(create).not.toHaveBeenCalled();
    expect(falconRecords()).toHaveLength(1);
  });

  it('reuses a record for that key with no recorded source, unchanged', async () => {
    const { account: source, sk } = await standardAccount();
    // The same key, imported from its phrase without a source.
    const { account: imported } = await Service.importFalconAccountFromMnemonic(
      {
        mnemonic: algosdk.mnemonicFromSeed(sk.slice(0, 32)),
        label: 'Imported',
      }
    );

    const { account, created } = await Service.createFalconSignerFor(source.id);

    expect(created).toBe(false);
    expect(account.id).toBe(imported.id);
    expect(falconRecords()).toEqual([
      expect.objectContaining({ id: imported.id, label: 'Imported' }),
    ]);
    expect(falconRecords()[0].derivedFrom).toBeUndefined();
  });

  it('refuses a record for that key that names another source', async () => {
    const { account: source } = await standardAccount();
    const first = await Service.createFalconSignerFor(source.id);
    await Service.updateAccountMetadata({
      id: first.account.id,
      derivedFrom: { accountId: 'elsewhere', address: 'ELSEWHERE' },
    } as never);

    await expect(Service.createFalconSignerFor(source.id)).rejects.toThrow();
    expect(falconRecords()).toHaveLength(1);
  });

  it('refuses when another kind of account sits at that address', async () => {
    const { account: source, sk } = await standardAccount();
    await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: expectedFalcon(sk).address,
      label: 'Watching it',
    });
    const create = jest.spyOn(AccountSecureStorage, 'storeAccountForCreation');

    await expect(Service.createFalconSignerFor(source.id)).rejects.toThrow(
      'already in the wallet as a watch account'
    );
    expect(create).not.toHaveBeenCalled();
    expect(falconRecords()).toEqual([]);
  });

  it('refuses, before any write, a derived address other than the one expected', async () => {
    const { account: source } = await standardAccount();
    const create = jest.spyOn(AccountSecureStorage, 'storeAccountForCreation');

    await expect(
      Service.createFalconSignerFor(source.id, undefined, {
        expectedAddress: algosdk.generateAccount().addr.toString(),
      })
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    expect(falconRecords()).toEqual([]);
  });

  it('refuses without post-quantum support, and without a PIN, writing nothing', async () => {
    const { account: source } = await standardAccount();
    const read = jest.spyOn(AccountSecureStorage, 'getPrivateKey');

    falconKeys.falconSelfTestHooks.record(false);
    await expect(Service.createFalconSignerFor(source.id)).rejects.toThrow(
      "This device can't use post-quantum accounts."
    );
    falconKeys.falconSelfTestHooks.record(true);

    jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(false);
    await expect(Service.createFalconSignerFor(source.id)).rejects.toThrow(
      'Set a PIN first'
    );
    expect(read).not.toHaveBeenCalled();
    expect(falconRecords()).toEqual([]);
  });

  it('refuses a source that is not an own-key account', async () => {
    const { account: source } = await standardAccount();
    const { account: pq } = await Service.createFalconSignerFor(source.id);
    await expect(Service.createFalconSignerFor(pq.id)).rejects.toThrow();
    expect(falconRecords()).toHaveLength(1);
  });
});

describe('createFalconSignerFor with a repair', () => {
  /** A post-quantum record for the account's key whose slot was emptied. */
  async function signerWithEmptySlot() {
    const { account: source, sk } = await standardAccount({
      backupVerified: true,
    });
    const { account: signer } = await Service.createFalconSignerFor(source.id);
    mockSecure.delete(`${SECRET_PREFIX}${signer.id}`);
    AccountSecureStorage.clearPrivateKeyCache();
    const record = falconRecords()[0];
    return { source, sk, signer: record };
  }

  const repairOf = (address: string, recordId: string) => ({
    expectedAddress: address,
    repair: { recordId },
  });

  it("puts the account's entropy back in the emptied slot, under the same record", async () => {
    const { source, sk, signer } = await signerWithEmptySlot();
    await expect(holdsUsableFalconKey(signer)).resolves.toBe(false);

    const { account, created } = await Service.createFalconSignerFor(
      source.id,
      undefined,
      repairOf(signer.address, signer.id)
    );

    await expect(holdsUsableFalconKey(signer)).resolves.toBe(true);
    expect(created).toBe(false);
    expect(account).toEqual(signer);
    expect(falconRecords()).toEqual([signer]);
    const key = await storedKey(signer.id);
    try {
      expect(Buffer.from(key).equals(Buffer.from(sk.slice(0, 32)))).toBe(true);
    } finally {
      key.fill(0);
    }
  });

  it('without a repair, reuses a record with an empty slot unchanged, still unusable', async () => {
    const { source, signer } = await signerWithEmptySlot();

    const { account, created } = await Service.createFalconSignerFor(source.id);

    expect(created).toBe(false);
    expect(account).toEqual(signer);
    expect(mockSecure.has(`${SECRET_PREFIX}${signer.id}`)).toBe(false);
    await expect(holdsUsableFalconKey(signer)).resolves.toBe(false);
  });

  it("never overwrites a slot that holds another key, or one that doesn't open", async () => {
    const { source, signer } = await signerWithEmptySlot();
    const { account: other } = await Service.importFalconAccountFromMnemonic({
      ...(await Service.prepareFalconAccount()),
      label: 'Other',
    });
    const otherPayload = mockSecure.get(`${SECRET_PREFIX}${other.id}`)!;

    for (const raw of [otherPayload, 'not a payload']) {
      mockSecure.set(`${SECRET_PREFIX}${signer.id}`, raw);
      AccountSecureStorage.clearPrivateKeyCache();
      await refusedWith(
        Service.createFalconSignerFor(
          source.id,
          undefined,
          repairOf(signer.address, signer.id)
        ),
        POST_QUANTUM_REPAIR_SLOT_OCCUPIED_COPY
      );
      expect(mockSecure.get(`${SECRET_PREFIX}${signer.id}`)).toBe(raw);
      expect(falconRecords().find((a) => a.id === signer.id)).toEqual(signer);
    }
  });

  it('replaces a watch account at that address, keeping its label and colour', async () => {
    const { account: source, sk } = await standardAccount({
      backupVerified: true,
    });
    const derived = expectedFalcon(sk);
    const F = derived.address;
    const watch = await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: F,
      label: 'My old key',
    });
    await Service.setActiveAccount(watch.id);

    const { account, created } = await Service.createFalconSignerFor(
      source.id,
      undefined,
      repairOf(F, watch.id)
    );

    expect(created).toBe(true);
    expect(account).toMatchObject({
      type: AccountType.FALCON,
      address: F,
      label: 'My old key',
      color: watch.color,
      backupVerified: true,
      derivedFrom: { accountId: source.id, address: source.address },
    });
    expect(wallet().accounts.filter((a) => a.address === F)).toEqual([
      expect.objectContaining({
        id: account.id,
        type: AccountType.FALCON,
        falconPublicKey: Buffer.from(derived.publicKey).toString('hex'),
      }),
    ]);
    expect(wallet().activeAccountId).toBe(account.id);
    await expect(holdsUsableFalconKey(account)).resolves.toBe(true);
  });

  it('names the replacement after the account when the watch account has no label', async () => {
    const { account: source, sk } = await standardAccount({ label: 'Savings' });
    const F = expectedFalcon(sk).address;
    const watch = await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: F,
      label: 'x',
    });
    await Service.updateAccountMetadata({ id: watch.id, label: '' });
    const activeBefore = wallet().activeAccountId;
    expect(activeBefore).not.toBe(watch.id);

    const { account } = await Service.createFalconSignerFor(
      source.id,
      undefined,
      repairOf(F, watch.id)
    );

    expect(account.label).toBe('Savings · post-quantum key');
    // The watch account was not active, so the active account is unchanged.
    expect(wallet().activeAccountId).toBe(activeBefore);
  });

  it('deletes and writes nothing when the derived address or the record is not the one named', async () => {
    const { account: source, sk } = await standardAccount();
    const F = expectedFalcon(sk).address;
    const watch = await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: F,
      label: 'Watching it',
    });
    const remove = jest.spyOn(Service, 'deleteAccount');
    const create = jest.spyOn(AccountSecureStorage, 'storeAccountForCreation');
    const repair = jest.spyOn(
      AccountSecureStorage,
      'repairMissingKeyForRestore'
    );

    // The key derives F, not this address.
    await refusedWith(
      Service.createFalconSignerFor(
        source.id,
        undefined,
        repairOf(algosdk.generateAccount().addr.toString(), watch.id)
      ),
      "This account's key doesn't derive that post-quantum address. Nothing was changed."
    );
    // F holds a record, but not the one named.
    await refusedWith(
      Service.createFalconSignerFor(
        source.id,
        undefined,
        repairOf(F, 'someone-else')
      ),
      POST_QUANTUM_REPAIR_CHANGED_COPY
    );

    expect(remove).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(wallet().accounts.filter((a) => a.address === F)).toEqual([
      expect.objectContaining({ id: watch.id, type: AccountType.WATCH }),
    ]);

    // An emptied post-quantum record, named by another id.
    await Service.deleteAccount(watch.id, {
      address: F,
      type: AccountType.WATCH,
      keyless: true,
    });
    remove.mockClear();
    const { account: signer } = await Service.createFalconSignerFor(source.id);
    mockSecure.delete(`${SECRET_PREFIX}${signer.id}`);
    await refusedWith(
      Service.createFalconSignerFor(
        source.id,
        undefined,
        repairOf(F, 'someone-else')
      ),
      POST_QUANTUM_REPAIR_CHANGED_COPY
    );
    expect(repair).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(mockSecure.has(`${SECRET_PREFIX}${signer.id}`)).toBe(false);
  });

  it('says the record changed when it stops being the one record there while the key is put back', async () => {
    const { source, signer } = await signerWithEmptySlot();
    const real =
      AccountSecureStorage.repairMissingKeyForRestore.bind(
        AccountSecureStorage
      );
    jest
      .spyOn(AccountSecureStorage, 'repairMissingKeyForRestore')
      .mockImplementation(async (entry, key, gen, stillListed) => {
        // Another record arrives at the address before the recheck.
        const w = wallet();
        w.accounts.push({ ...signer, id: 'second' });
        mockKv.set(WALLET_KEY, JSON.stringify(w));
        return real(entry, key, gen, stillListed);
      });

    await refusedWith(
      Service.createFalconSignerFor(
        source.id,
        undefined,
        repairOf(signer.address, signer.id)
      ),
      POST_QUANTUM_REPAIR_CHANGED_COPY
    );
    expect(mockSecure.has(`${SECRET_PREFIX}${signer.id}`)).toBe(false);
  });

  it('says a record without its saved details is incomplete, with no advice to remove it', async () => {
    const { source, signer } = await signerWithEmptySlot();
    mockKv.delete(internals.metadataKey(signer.id));

    await refusedWith(
      Service.createFalconSignerFor(
        source.id,
        undefined,
        repairOf(signer.address, signer.id)
      ),
      POST_QUANTUM_REPAIR_RECORD_INCOMPLETE_COPY
    );
    expect(POST_QUANTUM_REPAIR_RECORD_INCOMPLETE_COPY).not.toMatch(/remove/i);
    expect(POST_QUANTUM_REPAIR_RECORD_INCOMPLETE_COPY).toMatch(
      /restore its recovery phrase in a wallet that supports post-quantum keys/
    );
    expect(mockSecure.has(`${SECRET_PREFIX}${signer.id}`)).toBe(false);
  });

  describe('replacing a watch account', () => {
    async function watchAtF(label = 'Watching it') {
      const { account: source, sk } = await standardAccount();
      const F = expectedFalcon(sk).address;
      const watch = await Service.addWatchAccount({
        type: AccountType.WATCH,
        address: F,
        label,
      });
      return { source, F, watch };
    }
    const atF = (F: string) => wallet().accounts.filter((a) => a.address === F);

    it('keeps a hidden watch account hidden', async () => {
      const { source, F, watch } = await watchAtF();
      const w = wallet();
      w.accounts = w.accounts.map((a) =>
        a.id === watch.id ? { ...a, isHidden: true } : a
      );
      mockKv.set(WALLET_KEY, JSON.stringify(w));

      const { account } = await Service.createFalconSignerFor(
        source.id,
        undefined,
        repairOf(F, watch.id)
      );

      expect(account.isHidden).toBe(true);
      expect(atF(F)).toEqual([
        expect.objectContaining({ id: account.id, isHidden: true }),
      ]);
    });

    it('says the watch account was not replaced when it now holds a key, creating nothing', async () => {
      const { source, F, watch } = await watchAtF();
      mockSecure.set(`${SECRET_PREFIX}${watch.id}`, 'a key arrived');
      const create = jest.spyOn(
        AccountSecureStorage,
        'storeAccountForCreation'
      );

      await refusedWith(
        Service.createFalconSignerFor(
          source.id,
          undefined,
          repairOf(F, watch.id)
        ),
        POST_QUANTUM_REPAIR_WATCH_CHANGED_COPY
      );
      expect(create).not.toHaveBeenCalled();
      expect(atF(F)).toEqual([
        expect.objectContaining({ id: watch.id, type: AccountType.WATCH }),
      ]);
    });

    it('passes on a failure after the delete as it is, for the restore to read the wallet', async () => {
      const { source, F, watch } = await watchAtF();
      const failure = new Error('secure store refused');
      jest
        .spyOn(AccountSecureStorage, 'storeAccountForCreation')
        .mockRejectedValue(failure);

      await expect(
        Service.createFalconSignerFor(
          source.id,
          undefined,
          repairOf(F, watch.id)
        )
      ).rejects.toBe(failure);
      // The state left is the one a repair with no record there handles.
      expect(atF(F)).toEqual([]);
    });
  });

  it('refuses, as a refusal, when the app locks before the key is put back', async () => {
    const { source, signer } = await signerWithEmptySlot();
    const real =
      AccountSecureStorage.repairMissingKeyForRestore.bind(
        AccountSecureStorage
      );
    jest
      .spyOn(AccountSecureStorage, 'repairMissingKeyForRestore')
      .mockImplementation(async (...args) => {
        SessionKeyVault.clear();
        return real(...args);
      });

    await refusedWith(
      Service.createFalconSignerFor(
        source.id,
        undefined,
        repairOf(signer.address, signer.id)
      ),
      POST_QUANTUM_REPAIR_LOCKED_COPY
    );
    expect(mockSecure.has(`${SECRET_PREFIX}${signer.id}`)).toBe(false);
  });

  it('says the key put back is unconfirmed, never a refusal, when the slot reads back as not this key', async () => {
    const { source, signer } = await signerWithEmptySlot();
    slotWriteLandsOther(signer.id);

    const error = await Service.createFalconSignerFor(
      source.id,
      undefined,
      repairOf(signer.address, signer.id)
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PostQuantumRepairUnconfirmedError);
    expect(error).not.toBeInstanceOf(PostQuantumRefusedError);
    expect(mockSecure.get(`${SECRET_PREFIX}${signer.id}`)).toBe('not this key');
  });

  it('zeroes the key it read, every entropy copy, and the key it put back', async () => {
    const { source, signer } = await signerWithEmptySlot();
    const read = jest.spyOn(AccountSecureStorage, 'getPrivateKey');
    const repair = jest.spyOn(
      AccountSecureStorage,
      'repairMissingKeyForRestore'
    );
    const real = falconKeys.deriveFalcon;
    const entropies: Uint8Array[] = [];
    jest.spyOn(falconKeys, 'deriveFalcon').mockImplementation((entropy) => {
      entropies.push(entropy);
      return real(entropy);
    });

    await Service.createFalconSignerFor(
      source.id,
      undefined,
      repairOf(signer.address, signer.id)
    );

    expect(repair).toHaveBeenCalledTimes(1);
    const given = repair.mock.calls[0][1];
    expect(given).toHaveLength(32);
    expect(given.every((b) => b === 0)).toBe(true);
    const key = await read.mock.results[0].value;
    expect(key.every((b: number) => b === 0)).toBe(true);
    for (const entropy of entropies) {
      expect(entropy.every((b) => b === 0)).toBe(true);
    }
  });
});

describe('restorePostQuantumSigner: a failure is reported from the wallet read after it', () => {
  const NET = NetworkId.VOI_MAINNET;
  type Kind = 'missing' | 'falcon' | 'watch';
  const walletInternals = Service as unknown as {
    storeWallet: (...args: unknown[]) => Promise<unknown>;
  };
  const atF = (F: string) => wallet().accounts.filter((a) => a.address === F);
  const secretAt = (id: string) => mockSecure.has(`${SECRET_PREFIX}${id}`);

  /** An account rekeyed to F; at F nothing, a keyless FALCON record or a watch account. */
  async function rekeyedWith(kind: Kind) {
    const { account: source, sk } = await standardAccount();
    const F = expectedFalcon(sk).address;
    let recordId: string | undefined;
    if (kind === 'falcon') {
      const { account } = await Service.createFalconSignerFor(source.id);
      mockSecure.delete(`${SECRET_PREFIX}${account.id}`);
      AccountSecureStorage.clearPrivateKeyCache();
      recordId = account.id;
    } else if (kind === 'watch') {
      recordId = (
        await Service.addWatchAccount({
          type: AccountType.WATCH,
          address: F,
          label: 'Watching it',
        })
      ).id;
    }
    mockRekeyInfo.mockReset();
    mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
    return { source, F, recordId };
  }

  async function restoreFailsWith(sourceId: string, F: string, copy: string) {
    const error = await restorePostQuantumSigner(sourceId, NET, F).then(
      () => {
        throw new Error('the restore succeeded');
      },
      (e: unknown) => e as Error
    );
    expect(error.message).toBe(copy);
    expect(error.message).not.toMatch(/Nothing was sent/);
  }

  const KINDS: Kind[] = ['missing', 'falcon', 'watch'];

  it('restores on each path when nothing fails', async () => {
    for (const kind of KINDS) {
      const { source, F } = await rekeyedWith(kind);
      const account = await restorePostQuantumSigner(source.id, NET, F);
      expect(atF(F)).toEqual([
        expect.objectContaining({ id: account.id, type: AccountType.FALCON }),
      ]);
      await expect(holdsUsableFalconKey(account)).resolves.toBe(true);
    }
  });

  it('a journal write failing after the record committed reports a successful signer repair', async () => {
    for (const kind of ['missing', 'watch'] as Kind[]) {
      const { source, F } = await rekeyedWith(kind);
      const commit = jest
        .spyOn(AccountSecureStorage, 'commitPendingCreate')
        .mockRejectedValueOnce(new Error('journal write failed'));

      const account = await restorePostQuantumSigner(source.id, NET, F);
      expect(commit).toHaveBeenCalledTimes(1);
      const held = atF(F);
      expect(held).toEqual([
        expect.objectContaining({ id: account.id, type: AccountType.FALCON }),
      ]);
      expect(secretAt(held[0].id)).toBe(true);
      await expect(holdsUsableFalconKey(account)).resolves.toBe(true);
      commit.mockRestore();
    }
  });

  it('the app locking before the read-back reads as saved, unchecked', async () => {
    const real = Service.createFalconSignerFor.bind(Service);
    for (const kind of KINDS) {
      const { source, F } = await rekeyedWith(kind);
      const create = jest
        .spyOn(Service, 'createFalconSignerFor')
        .mockImplementation(async (...args) => {
          const result = await real(...args);
          SessionKeyVault.clear();
          return result;
        });

      await restoreFailsWith(
        source.id,
        F,
        POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY
      );
      const held = atF(F);
      expect(held).toEqual([
        expect.objectContaining({ type: AccountType.FALCON }),
      ]);
      expect(secretAt(held[0].id)).toBe(true);
      create.mockRestore();
      SessionKeyVault.set('123456', 'pin');
    }
  });

  it('a watch delete failing before it removed anything reads as kept', async () => {
    const { source, F, recordId } = await rekeyedWith('watch');
    jest
      .spyOn(AccountSecureStorage, 'deleteAccount')
      .mockRejectedValueOnce(new Error('keychain busy'));

    await restoreFailsWith(source.id, F, POST_QUANTUM_REPAIR_WATCH_KEPT_COPY);
    expect(atF(F)).toEqual([expect.objectContaining({ id: recordId })]);
  });

  it('a watch delete whose wallet write fails after its stored items went reads as kept, as the wallet still lists it', async () => {
    const { source, F, recordId } = await rekeyedWith('watch');
    const realDelete =
      AccountSecureStorage.deleteAccount.bind(AccountSecureStorage);
    const store = jest.spyOn(walletInternals, 'storeWallet');
    jest
      .spyOn(AccountSecureStorage, 'deleteAccount')
      .mockImplementation(async (...args) => {
        await realDelete(...args);
        store.mockRejectedValueOnce(new Error('wallet write failed'));
      });

    await restoreFailsWith(source.id, F, POST_QUANTUM_REPAIR_WATCH_KEPT_COPY);
    expect(atF(F)).toEqual([
      expect.objectContaining({ id: recordId, type: AccountType.WATCH }),
    ]);
    expect(mockKv.has(internals.metadataKey(recordId!))).toBe(false);
  });

  it('a watch delete whose wallet write landed and then threw reads as removed', async () => {
    const { source, F } = await rekeyedWith('watch');
    const realStore = walletInternals.storeWallet.bind(Service);
    const create = jest.spyOn(AccountSecureStorage, 'storeAccountForCreation');
    jest
      .spyOn(walletInternals, 'storeWallet')
      .mockImplementationOnce(async (...args) => {
        await realStore(...args);
        throw new Error('failed after the write');
      });

    await restoreFailsWith(
      source.id,
      F,
      POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY
    );
    expect(atF(F)).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it('a create failing before it saved anything reads as removed after a watch account, not added otherwise', async () => {
    for (const [kind, copy] of [
      ['watch', POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY],
      ['missing', POST_QUANTUM_REPAIR_NOT_ADDED_COPY],
    ] as [Kind, string][]) {
      const { source, F } = await rekeyedWith(kind);
      const create = jest
        .spyOn(AccountSecureStorage, 'storeAccountForCreation')
        .mockRejectedValueOnce(new Error('secure store refused'));

      await restoreFailsWith(source.id, F, copy);
      expect(atF(F)).toEqual([]);
      create.mockRestore();
    }
  });

  it('a failure before the key is put back reads as not added, from the slot rather than the record', async () => {
    const { source, F, recordId } = await rekeyedWith('falcon');
    jest
      .spyOn(AccountSecureStorage, 'getPrivateKey')
      .mockRejectedValueOnce(new Error('key read failed'));

    await restoreFailsWith(source.id, F, POST_QUANTUM_REPAIR_NOT_ADDED_COPY);
    expect(atF(F)).toEqual([expect.objectContaining({ id: recordId })]);
    expect(secretAt(recordId!)).toBe(false);
  });

  it('a write with an unknown outcome reads as unconfirmed, wherever it was', async () => {
    const cases: [Kind, () => void][] = [
      [
        'watch',
        () =>
          jest
            .spyOn(AccountSecureStorage, 'deleteAccount')
            .mockRejectedValueOnce(new WriteOutcomeUnknownError(true)),
      ],
      [
        'watch',
        () =>
          jest
            .spyOn(AccountSecureStorage, 'storeAccountForCreation')
            .mockRejectedValueOnce(
              new WriteOutcomeUnknownError(true, 'create')
            ),
      ],
      [
        'missing',
        () =>
          jest
            .spyOn(AccountSecureStorage, 'storeAccountForCreation')
            .mockRejectedValueOnce(
              new WriteOutcomeUnknownError(true, 'create')
            ),
      ],
      [
        'falcon',
        () =>
          jest
            .spyOn(AccountSecureStorage, 'repairMissingKeyForRestore')
            .mockRejectedValueOnce(
              new WriteOutcomeUnknownError(true, 'restore')
            ),
      ],
    ];
    for (const [kind, fail] of cases) {
      const { source, F } = await rekeyedWith(kind);
      fail();
      await restoreFailsWith(
        source.id,
        F,
        POST_QUANTUM_REPAIR_UNCONFIRMED_COPY
      );
    }
  });

  it('a key put back that reads back as not this key reads as unconfirmed, not from the filled slot', async () => {
    const { source, F, recordId } = await rekeyedWith('falcon');
    slotWriteLandsOther(recordId!);

    await restoreFailsWith(source.id, F, POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);
    expect(atF(F)).toEqual([expect.objectContaining({ id: recordId })]);
    expect(secretAt(recordId!)).toBe(true);
  });

  it('a refusal made before any write passes through as it is', async () => {
    const { source, F, recordId } = await rekeyedWith('watch');
    mockSecure.set(`${SECRET_PREFIX}${recordId}`, 'a key arrived');

    const error = await restorePostQuantumSigner(source.id, NET, F).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(PostQuantumRefusedError);
    expect((error as Error).message).toBe(
      POST_QUANTUM_REPAIR_WATCH_CHANGED_COPY
    );
    expect(atF(F)).toEqual([expect.objectContaining({ id: recordId })]);
  });
});

describe('falconSlotIsEmpty', () => {
  it('reads an occupied slot as not empty without decrypting it or deriving a key', async () => {
    const { account: source } = await standardAccount();
    const { account: signer } = await Service.createFalconSignerFor(source.id);
    AccountSecureStorage.clearPrivateKeyCache();
    const decrypt = jest.spyOn(internals, 'decryptPrivateKey');
    const decryptV2 = jest.spyOn(internals, 'tryDecryptV2Blobs');
    const read = jest.spyOn(AccountSecureStorage, 'getPrivateKey');
    const derive = jest.spyOn(falconKeys, 'deriveFalcon');

    await expect(falconSlotIsEmpty(signer)).resolves.toBe(false);

    expect(decrypt).not.toHaveBeenCalled();
    expect(decryptV2).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(derive).not.toHaveBeenCalled();
  });

  it('reads a slot with only a legacy blob as not empty', async () => {
    const { account: source } = await standardAccount();
    const { account: signer } = await Service.createFalconSignerFor(source.id);
    const payload = mockSecure.get(`${SECRET_PREFIX}${signer.id}`)!;
    mockSecure.delete(`${SECRET_PREFIX}${signer.id}`);
    mockSecure.set(`voi_account_${signer.id}`, payload);

    await expect(falconSlotIsEmpty(signer)).resolves.toBe(false);
  });

  it('reads an emptied slot as empty', async () => {
    const { account: source } = await standardAccount();
    const { account: signer } = await Service.createFalconSignerFor(source.id);
    mockSecure.delete(`${SECRET_PREFIX}${signer.id}`);

    await expect(falconSlotIsEmpty(signer)).resolves.toBe(true);
  });

  it('reads a failed slot read as not empty', async () => {
    const { account: source } = await standardAccount();
    const { account: signer } = await Service.createFalconSignerFor(source.id);
    mockSecure.delete(`${SECRET_PREFIX}${signer.id}`);
    const platform = jest.requireMock('@/platform') as {
      secureStorage: { getItem: jest.Mock };
    };
    platform.secureStorage.getItem.mockRejectedValueOnce(
      new Error('keychain read failed')
    );

    await expect(falconSlotIsEmpty(signer)).resolves.toBe(false);
  });
});

describe('pending upgrade markers', () => {
  const marker = (txId: string) => ({
    sourceAddress: 'SOURCE',
    networkId: 'voi-mainnet' as never,
    txId,
    lastValid: '1100',
  });

  it('adds and clears a marker on the signer record', async () => {
    const { account: source } = await standardAccount();
    const { account } = await Service.createFalconSignerFor(source.id);

    await Service.addPendingUpgrade(account.id, marker('T1'));
    await Service.addPendingUpgrade(account.id, marker('T2'));
    expect(falconRecords()[0].pendingUpgrades).toEqual([
      marker('T1'),
      marker('T2'),
    ]);

    await Service.clearPendingUpgrade(account.id, marker('T1'));
    expect(falconRecords()[0].pendingUpgrades).toEqual([marker('T2')]);
    await Service.clearPendingUpgrade(account.id, marker('T2'));
    expect(falconRecords()[0].pendingUpgrades).toBeUndefined();
  });

  it('refuses a marker on a record that is not post-quantum', async () => {
    const { account: source } = await standardAccount();
    await expect(
      Service.addPendingUpgrade(source.id, marker('T1'))
    ).rejects.toThrow();
  });
});
