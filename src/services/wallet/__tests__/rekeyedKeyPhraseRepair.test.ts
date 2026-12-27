/**
 * Importing a phrase whose standard address is already in the wallet as a
 * rekeyed account that owns its key, with an empty key slot: the import puts
 * the key back into that record and reports it as a key restored. The record
 * keeps its label, signing authority and flag, and no second record is made.
 * A record that doesn't own its key, a slot that holds the key already, two
 * records at the address or another kind of record keep the duplicate error,
 * with nothing written.
 *
 * SECURITY NOTE: throwaway algosdk keys only; storage is an in-memory Map.
 */

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();
// What the next set of a secret slot stores instead of the value it was given.
const mockNextSecret: { value: string | null } = { value: null };
// Runs once, right after the account list is next written.
const mockAfterList: { run: (() => void) | null } = { run: null };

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
      getItem: async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null,
      setItem: async (k: string, v: string) => {
        const swap = k.startsWith('voi_account_secret_')
          ? mockNextSecret.value
          : null;
        if (swap !== null) mockNextSecret.value = null;
        mockSecure.set(k, swap ?? v);
      },
      deleteItem: async (k: string) => {
        mockSecure.delete(k);
      },
      getItemWithAuth: async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null,
      setItemWithAuth: async (k: string, v: string) => {
        mockSecure.set(k, v);
      },
    },
    storage: {
      getItem: async (k: string) => (mockKv.has(k) ? mockKv.get(k)! : null),
      setItem: async (k: string, v: string) => {
        mockKv.set(k, v);
        if (k === 'voi_account_list' && mockAfterList.run) {
          const run = mockAfterList.run;
          mockAfterList.run = null;
          run();
        }
      },
      removeItem: async (k: string) => {
        mockKv.delete(k);
      },
      multiRemove: async (keys: string[]) => {
        keys.forEach((k) => mockKv.delete(k));
      },
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'rekeyed-key-repair-device' },
  };
});
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiRemove: jest.fn(async () => {}),
    multiSet: jest.fn(async () => {}),
    getAllKeys: jest.fn(async () => []),
  },
}));
jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/notifications/subscribePass', () => ({
  invalidateAccountSubscribePasses: jest.fn(),
}));
jest.mock('@/services/wallet/postQuantumScan', () => ({
  startBackgroundSaltScan: jest.fn(async () => null),
  cancelBackgroundSaltScans: jest.fn(),
}));
// The fresh-auth gate is a UI prompt; the capability is not issued here.
jest.mock('@/services/secure/freshAuth', () => ({
  FreshAuthError: class FreshAuthError extends Error {},
  consumeFreshAuth: jest.fn(),
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { WriteOutcomeUnknownError } from '@/services/secure/boundedWrites';
import { collectAccounts } from '@/services/backup/collectors';
import {
  AccountExistsError,
  AccountType,
  ResetRacedError,
  type AccountMetadata,
  type RekeyedAccountMetadata,
  type Wallet,
} from '@/types/wallet';
import { redactError } from '@/utils/logRedaction';
import { useRestoreNoticeStore } from '@/store/restoreNoticeStore';
import { CHAIN_NETWORKS } from '../accountState';
import { MultiAccountWalletService as Service } from '../index';
import { importResolvedPhrase } from '../postQuantumRestore';
import type { PhraseResolution } from '../phraseResolve';
import { RekeyedKeyRepairError } from '../rekeyedKeyRepairError';

const PIN = '123456';
const WALLET_KEY = 'voi_wallet_metadata';
const LIST = 'voi_account_list';
const PENDING = 'voi_pending_account_creates';
const SLOT = (id: string) => `voi_account_secret_${id}`;
const META = (id: string) => `voi_account_metadata_${id}`;
const CAP = { __brand: 'FreshAuthCapability' } as never;

const internals = AccountSecureStorage as unknown as {
  secureResetGeneration: number;
  scheduleV2UpgradeAfterStore(ids: string[]): void;
};
const service = Service as unknown as {
  accountFromMnemonic(mnemonic: string): algosdk.Account;
};

const wallet = (): Wallet => JSON.parse(mockKv.get(WALLET_KEY)!) as Wallet;
const saveWallet = (blob: Wallet) =>
  mockKv.set(WALLET_KEY, JSON.stringify(blob));
const recordsAt = (address: string) =>
  wallet().accounts.filter((a) => a.address === address);

interface Phrase {
  mnemonic: string;
  address: string;
}
function newPhrase(): Phrase {
  const kp = algosdk.generateAccount();
  return {
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    address: kp.addr.toString(),
  };
}

/**
 * The phrase's account as a rekeyed record that owns its key, its key slot
 * holding the key. `change` edits the record first.
 */
async function seedRekeyed(
  p: Phrase,
  change: Partial<RekeyedAccountMetadata> = {}
): Promise<RekeyedAccountMetadata> {
  const { id } = await Service.importStandardAccount({
    type: AccountType.STANDARD,
    mnemonic: p.mnemonic,
    label: 'Savings',
  });
  const blob = wallet();
  const index = blob.accounts.findIndex((a) => a.id === id);
  const record = {
    ...blob.accounts[index],
    type: AccountType.REKEYED,
    authAddress: algosdk.generateAccount().addr.toString(),
    originalOwner: true,
    canSign: false,
    backupVerified: false,
    ...change,
  } as unknown as RekeyedAccountMetadata;
  // Only a standard record has this field.
  delete (record as { mnemonic?: string }).mnemonic;
  blob.accounts[index] = record;
  saveWallet(blob);
  await AccountSecureStorage.storeAccountMetadataForCreation(
    record as AccountMetadata,
    AccountSecureStorage.getResetGeneration()
  );
  return record;
}

/** Empties the key slot; with `all`, the metadata and the list entry too. */
function removeKey(id: string, all = false) {
  mockSecure.delete(SLOT(id));
  if (all) {
    mockKv.delete(META(id));
    const list = JSON.parse(mockKv.get(LIST)!) as string[];
    mockKv.set(LIST, JSON.stringify(list.filter((other) => other !== id)));
  }
  AccountSecureStorage.clearPrivateKeyCache();
}

function importPhrase(p: Phrase, backupVerified = false) {
  return importResolvedPhrase({
    plan: 'standard',
    mnemonic: p.mnemonic,
    backupVerified,
    resolution: {
      standard: {
        address: p.address,
        byNetwork: Object.fromEntries(
          CHAIN_NETWORKS.map((n) => [n, { status: 'state' }])
        ),
      },
      postQuantum: null,
      postQuantumUnavailable: false,
      discoveryFailed: false,
      rekeyedOffers: [],
      legacy: null,
      decision: { kind: 'import', plan: 'standard', why: 'standard-only' },
    } as unknown as PhraseResolution,
    importers: {
      importStandard: (r) => Service.importStandardAccount(r),
      importPostQuantum: (r) => Service.importFalconAccountFromMnemonic(r),
      repairRekeyed: (r) => Service.repairRekeyedKeyFromPhrase(r),
    },
  });
}
const repair = (p: Phrase, backupVerified = false) =>
  Service.repairRekeyedKeyFromPhrase({ mnemonic: p.mnemonic, backupVerified });

const snapshot = () => ({
  secure: new Map(mockSecure),
  kv: new Map(mockKv),
});
function expectUnchanged(before: ReturnType<typeof snapshot>) {
  expect(new Map(mockSecure)).toEqual(before.secure);
  expect(new Map(mockKv)).toEqual(before.kv);
}
async function expectKeyReads(record: AccountMetadata) {
  await expect(
    AccountSecureStorage.inspectSecretSlot(record.id, record.address, 'ed25519')
  ).resolves.toEqual({ state: 'key-matches', vault: 'unlocked' });
}

beforeEach(async () => {
  mockSecure.clear();
  mockKv.clear();
  mockNextSecret.value = null;
  mockAfterList.run = null;
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  useRestoreNoticeStore.getState().dismiss();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .spyOn(internals, 'scheduleV2UpgradeAfterStore')
    .mockImplementation(() => {});
  await AccountSecureStorage.setupPin(PIN, 'pin');
  SessionKeyVault.set(PIN, 'pin');
});

afterEach(() => {
  jest.restoreAllMocks();
  SessionKeyVault.clear();
});

describe('a phrase import puts the key back into the rekeyed record', () => {
  it.each([
    ['only the key gone', false],
    ['the key, the secure metadata and the list entry gone', true],
  ])('%s', async (_name, all) => {
    const p = newPhrase();
    const other = await Service.importStandardAccount({
      type: AccountType.STANDARD,
      mnemonic: newPhrase().mnemonic,
      label: 'Other',
    });
    const record = await seedRekeyed(p);
    removeKey(record.id, all);
    const blob = mockKv.get(WALLET_KEY);
    const otherKey = mockSecure.get(SLOT(other.id));

    const result = await importPhrase(p);

    expect(result.keyRestored).toEqual([
      { kind: 'standard', address: p.address },
    ]);
    expect(result.added).toEqual([]);
    expect(result.alreadyPresent).toEqual([]);
    // The wallet itself is untouched: one record, every field as it was.
    expect(mockKv.get(WALLET_KEY)).toBe(blob);
    expect(recordsAt(p.address)).toEqual([record]);
    expect(recordsAt(p.address)[0]).toMatchObject({
      type: AccountType.REKEYED,
      label: 'Savings',
      authAddress: record.authAddress,
      originalOwner: true,
    });
    expect(JSON.parse(mockKv.get(LIST)!)).toEqual([other.id, record.id]);
    expect(mockSecure.get(SLOT(other.id))).toBe(otherKey);
    await expectKeyReads(record);
    expect(useRestoreNoticeStore.getState().notice?.keyRestored).toEqual(
      result.keyRestored
    );
  });

  it('a backup made afterward has the phrase and leaves nothing out', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id, true);
    expect((await collectAccounts(CAP)).leftOut).toHaveLength(1);

    await importPhrase(p);

    const collected = await collectAccounts(CAP);
    expect(collected.leftOut).toEqual([]);
    expect(collected.accounts).toHaveLength(1);
    expect(collected.accounts[0].mnemonic).toBe(p.mnemonic);
  });

  it('the derived key is zeroed', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id);
    const derive = jest.spyOn(service, 'accountFromMnemonic');

    await expect(repair(p)).resolves.toEqual(record);

    const { sk } = derive.mock.results[0].value as algosdk.Account;
    expect(sk.every((byte) => byte === 0)).toBe(true);
  });
});

describe('the duplicate error stays, with nothing written', () => {
  it.each([
    ['the slot already holds the key', async () => {}],
    [
      'the record does not own its key',
      async (record: RekeyedAccountMetadata) => {
        const blob = wallet();
        (blob.accounts[0] as RekeyedAccountMetadata).originalOwner = false;
        saveWallet(blob);
        removeKey(record.id, true);
      },
    ],
    [
      'two records at the address',
      async (record: RekeyedAccountMetadata) => {
        const blob = wallet();
        blob.accounts.push({ ...record, id: 'second' });
        saveWallet(blob);
        removeKey(record.id, true);
      },
    ],
    [
      'a watch account',
      async (record: RekeyedAccountMetadata) => {
        const blob = wallet();
        blob.accounts = [
          { ...record, type: AccountType.WATCH } as unknown as AccountMetadata,
        ];
        saveWallet(blob);
        removeKey(record.id, true);
      },
    ],
  ])('%s', async (_name, arrange) => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    await arrange(record);
    const before = snapshot();

    await expect(repair(p, true)).resolves.toBeNull();
    await expect(importPhrase(p, true)).rejects.toThrow(
      new AccountExistsError('Account already exists in wallet')
    );

    expectUnchanged(before);
  });

  it('the wallet cannot be read: null, so the caller reports the duplicate', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id);
    jest
      .spyOn(Service, 'readWalletStrict')
      .mockRejectedValue(new Error('storage unavailable'));

    await expect(repair(p)).resolves.toBeNull();
    expect(mockSecure.has(SLOT(record.id))).toBe(false);
  });
});

describe('a repair that adds no key says why', () => {
  const LOCKED =
    "The wallet locked, so this account's key wasn't added. Unlock it, then import the phrase again.";
  const OCCUPIED =
    "This phone already stores something else for this account, so its key wasn't added.";
  const NOT_ELIGIBLE =
    "This account's details on this phone couldn't be used, so its key wasn't added.";
  const SKIPPED =
    "This account couldn't be checked safely, so its key wasn't added. Try again later.";
  const UNCONFIRMED =
    "Couldn't confirm that this account's key was added. Close and reopen the app, then import the phrase again to check.";

  async function expectError(
    p: Phrase,
    outcome: 'refused' | 'unconfirmed',
    message: string
  ) {
    const error = await repair(p).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RekeyedKeyRepairError);
    expect(error).toMatchObject({ outcome, message });
  }

  it.each([
    ['the vault is locked', LOCKED, () => SessionKeyVault.clear()],
    [
      "the slot holds another account's key",
      OCCUPIED,
      (id: string, otherId: string) =>
        mockSecure.set(SLOT(id), mockSecure.get(SLOT(otherId))!),
    ],
    [
      "the slot holds something that doesn't open",
      OCCUPIED,
      (id: string) => mockSecure.set(SLOT(id), 'not a payload'),
    ],
    [
      'the secure metadata names another account',
      NOT_ELIGIBLE,
      (id: string, otherId: string) =>
        mockKv.set(META(id), mockKv.get(META(otherId))!),
    ],
    [
      'an account creation is pending for the id',
      SKIPPED,
      (id: string) => mockKv.set(PENDING, JSON.stringify({ [id]: 't9' })),
    ],
  ] as [string, string, (id: string, otherId: string) => void][])(
    '%s',
    async (_name, message, arrange) => {
      const p = newPhrase();
      const other = await Service.importStandardAccount({
        type: AccountType.STANDARD,
        mnemonic: newPhrase().mnemonic,
      });
      const record = await seedRekeyed(p);
      removeKey(record.id);
      arrange(record.id, other.id);
      const before = snapshot();

      await expectError(p, 'refused', message);
      await expect(importPhrase(p)).rejects.toThrow(message);

      expectUnchanged(before);
    }
  );

  it.each([
    ['id', { id: 'another-id' }],
    ['type', { type: AccountType.STANDARD }],
    ['flag', { originalOwner: false }],
  ])('the record changes its %s meanwhile', async (_name, change) => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id);
    const before = snapshot();
    const changed = wallet();
    changed.accounts[0] = { ...changed.accounts[0], ...change } as never;
    jest
      .spyOn(Service, 'readWalletStrict')
      .mockResolvedValueOnce(wallet())
      .mockResolvedValue(changed);

    await expectError(p, 'refused', NOT_ELIGIBLE);

    expectUnchanged(before);
  });

  it('the stored key does not read back as this one: unconfirmed', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id);
    mockNextSecret.value = 'garbage';

    await expectError(p, 'unconfirmed', UNCONFIRMED);
  });

  it('a write whose outcome is unknown: unconfirmed', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id);
    jest
      .spyOn(AccountSecureStorage, 'repairMissingKeyForRestore')
      .mockRejectedValue(new WriteOutcomeUnknownError(true, 'restore'));

    await expectError(p, 'unconfirmed', UNCONFIRMED);
  });

  it('a reset during the repair is passed on, with no key written', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id, true);
    mockAfterList.run = () => {
      internals.secureResetGeneration += 1;
    };

    await expect(repair(p)).rejects.toBeInstanceOf(ResetRacedError);
    expect(mockSecure.has(SLOT(record.id))).toBe(false);
  });

  it('a reset right after the call started is passed on too', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id);
    const before = snapshot();

    const repaired = repair(p);
    internals.secureResetGeneration += 1;

    await expect(repaired).rejects.toBeInstanceOf(ResetRacedError);
    expectUnchanged(before);
  });
});

describe('the backup status after a repair', () => {
  it('a typed phrase marks the record as backed up', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id, true);

    await importPhrase(p, true);

    expect(recordsAt(p.address)).toEqual([
      {
        ...record,
        backupVerified: true,
        backupCreatedAt: expect.any(String),
      },
    ]);
  });

  it('a pasted phrase does not', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id, true);
    const mark = jest.spyOn(Service, 'markBackupVerified');

    await importPhrase(p, false);

    expect(recordsAt(p.address)).toEqual([record]);
    expect(mark).not.toHaveBeenCalled();
  });

  it('a failure to mark it still reports the key as put back', async () => {
    const p = newPhrase();
    const record = await seedRekeyed(p);
    removeKey(record.id);
    const failure = new Error(`no record at ${p.address}`);
    jest.spyOn(Service, 'markBackupVerified').mockRejectedValue(failure);

    await expect(repair(p, true)).resolves.toEqual(record);

    await expectKeyReads(record);
    expect(console.warn).toHaveBeenCalledWith(
      expect.any(String),
      redactError(failure)
    );
    const logged = JSON.stringify(jest.mocked(console.warn).mock.calls);
    expect(logged).not.toContain(p.address);
    expect(logged).not.toContain(p.mnemonic);
  });
});
