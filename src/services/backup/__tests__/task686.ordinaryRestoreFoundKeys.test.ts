// Ordinary restores after PIN removal protect found keys and their metadata.
// SECURITY NOTE: throwaway keys only; nothing is logged.

jest.mock('@/platform', () =>
  require('../../secure/__tests__/fixtures/task478Platform').createTask478Platform()
);
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiRemove: jest.fn(async () => {}),
    multiSet: jest.fn(async () => {}),
    multiGet: jest.fn(async (keys: string[]) => keys.map((k) => [k, null])),
    getAllKeys: jest.fn(async () => []),
  },
}));
jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));

const mockFiles = new Map<string, string>();
jest.mock('expo-file-system', () => {
  class Directory {
    get exists() {
      return true;
    }
    async create() {}
  }
  class File {
    uri: string;
    constructor(a: unknown, b?: string) {
      this.uri = typeof a === 'string' ? a : `file:///mock/${b}`;
    }
    async write(content: string) {
      mockFiles.set(this.uri, content);
    }
    async text() {
      return mockFiles.get(this.uri) ?? '';
    }
  }
  return { Directory, File, Paths: { cache: 'file:///mock/cache' } };
});
jest.mock('expo-sharing', () => ({
  isAvailableAsync: async () => false,
  shareAsync: async () => {},
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '9.9.9' } },
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { removePinKeptForFoundAccounts } from '@/services/secure/orphanPin';
import { MultiAccountWalletService } from '@/services/wallet';
import { restoreAccounts } from '../restorers';
import { AccountType } from '@/types/wallet';
import {
  LEGACY,
  PIN,
  REGISTRY_KEY,
  SECRET,
  boot,
  mockPlatform,
  pinDeviceWithTwoOrphans,
  readRegistry,
  resetAll,
  slotState,
  unlock,
  writeUnboundKey,
  type Orphan,
} from '../../secure/__tests__/fixtures/task478Helpers';
import { BackupService } from '../index';
import { encryptBackup } from '../encryption';
import type { BackupAccountData } from '../types';

jest.setTimeout(30000);

const PASSWORD = 'correct horse battery staple backup!';
const NEW_PIN = '654321';
const LIST_KEY = 'voi_account_list';
const JOURNAL_KEY = 'voi_pending_account_creates';
const METADATA = (id: string) => `voi_account_metadata_${id}`;

/** A STANDARD backup record whose phrase is in the file; `sk` picks the key. */
function standard(id: string, sk?: Uint8Array) {
  const kp = sk
    ? algosdk.mnemonicToSecretKey(algosdk.secretKeyToMnemonic(sk))
    : algosdk.generateAccount();
  const address = kp.addr.toString();
  const record = {
    id,
    address,
    publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
      'hex'
    ),
    type: AccountType.STANDARD,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: new Date().toISOString(),
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    hasBackup: true,
  } as BackupAccountData;
  return { record, sk: kp.sk };
}

let fileSeq = 0;
/** An encrypted backup of `accounts`. A record flagged `withoutKey` gets its
 *  left-out entry, as the collector writes one. */
async function backupFile(accounts: BackupAccountData[]): Promise<string> {
  const leftOut = accounts
    .filter((account) => account.withoutKey === true)
    .map((account) => ({
      address: account.address,
      label: account.label,
      reason: 'key-unreadable',
    }));
  const envelope = await encryptBackup(
    JSON.stringify({
      version: 1,
      createdAt: new Date().toISOString(),
      appVersion: '9.9.9',
      accounts,
      settings: {},
      friends: [],
      experimental: {},
      ...(leftOut.length > 0 ? { incomplete: { leftOut } } : {}),
    }),
    PASSWORD,
    {
      incomplete: leftOut.length > 0,
      postQuantum: accounts.some(
        (account) => account.type === AccountType.FALCON
      ),
    }
  );
  const uri = `file:///test/${++fileSeq}`;
  mockFiles.set(uri, JSON.stringify(envelope));
  return uri;
}

/**
 * A PIN device whose boot quarantined each of `v2` (rewrapped under the PIN)
 * and `formatA` (device-key envelopes, which read without the PIN). Each stays
 * on the account list unless `registryOnly`, which takes every found id off the
 * list and the journal. The wallet blob is empty and the vault locked.
 */
async function foundKeysDevice(opts: {
  v2?: string[];
  formatA?: string[];
  registryOnly?: boolean;
}) {
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  const orphans: Record<string, Orphan> = {};
  for (const id of opts.v2 ?? []) {
    orphans[id] = await writeUnboundKey(id);
    await AccountSecureStorage.migrateAccountToV2(id, PIN, 'pin');
  }
  for (const id of opts.formatA ?? []) {
    orphans[id] = await writeUnboundKey(id);
  }
  await boot();
  const ids = Object.keys(orphans);
  expect(readRegistry().sort()).toEqual([...ids].sort());
  if (opts.registryOnly) {
    mockPlatform.__kv.set(LIST_KEY, '[]');
    mockPlatform.__kv.set(JOURNAL_KEY, '{}');
    expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
  } else {
    expect((await AccountSecureStorage.readAccountListStrict()).sort()).toEqual(
      [...ids].sort()
    );
  }
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  return orphans;
}

/** A found id's slot, its metadata and the registry, byte for byte. */
const foundRecordsOf = (id: string) => ({
  slot: mockPlatform.__secure.get(SECRET(id)),
  legacySlot: mockPlatform.__secure.get(LEGACY(id)),
  metadataKv: mockPlatform.__kv.get(METADATA(id)),
  metadataSecure: mockPlatform.__secure.get(METADATA(id)),
  registry: mockPlatform.__kv.get(REGISTRY_KEY),
});

/** setupPin with a new PIN, then the vault opened with it. */
async function setNewPin() {
  await expect(
    AccountSecureStorage.setupPin(NEW_PIN, 'pin')
  ).resolves.toBeUndefined();
  expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
  SessionKeyVault.set(NEW_PIN, 'pin');
  AccountSecureStorage.clearPrivateKeyCache();
}

/** The key stored under `id` is `sk`. */
async function expectKey(id: string, sk: Uint8Array) {
  const key = await AccountSecureStorage.getPrivateKey(id);
  expect(Buffer.from(key).equals(Buffer.from(sk))).toBe(true);
}

beforeEach(() => {
  resetAll();
  mockFiles.clear();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('ordinary restore beside found keys on a device with no PIN', () => {
  it.each([false, true])(
    'I1/I2: retry after interrupted forgotten-PIN restore, registryOnly=%s',
    async (registryOnly) => {
      const { 'orphan-a': orphan } = await foundKeysDevice({
        formatA: ['orphan-a'],
        registryOnly,
      });
      let records = foundRecordsOf('orphan-a');
      const one = standard('file-1');
      const uri = await backupFile([
        one.record,
        standard('orphan-a', orphan.sk).record,
      ]);
      jest
        .spyOn(MultiAccountWalletService, 'isDeviceFreshStrict')
        .mockRejectedValueOnce(new Error('freshness read unavailable'));

      await expect(
        BackupService.restoreBackup(uri, PASSWORD, { removeOldPin: true })
      ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
      expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
      expect(foundRecordsOf('orphan-a')).toEqual(records);
      expect(await slotState('orphan-a', orphan.address)).toBe('key-matches');
      await expect(
        BackupService.restoreBackup(uri, PASSWORD, { removeOldPin: true })
      ).rejects.toThrow(/no PIN to remove/);
      await boot();
      // Reconcile may refresh found metadata; preserve the post-boot records.
      records = foundRecordsOf('orphan-a');

      const result = await BackupService.restoreBackup(uri, PASSWORD, {});

      expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
        ['file-1', 'added'],
        ['orphan-a', 'added-new-id'],
      ]);
      const storedId = result.records[1].storedId!;
      expect(storedId).not.toBe('orphan-a');
      expect(foundRecordsOf('orphan-a')).toEqual(records);
      await setNewPin();
      expect(foundRecordsOf('orphan-a')).toEqual(records);
      await expectKey('file-1', one.sk);
      await expectKey(storedId, orphan.sk);
      expect(
        (await AccountSecureStorage.readAccountListStrict()).sort()
      ).toEqual(['file-1', storedId].sort());
    }
  );

  it('I3: ordinary restore after the unknown-PIN exit protects a matching found key', async () => {
    const { 'orphan-a': orphan } = await foundKeysDevice({
      formatA: ['orphan-a'],
    });
    const records = foundRecordsOf('orphan-a');
    const one = standard('file-1');
    const uri = await backupFile([
      one.record,
      standard('orphan-a', orphan.sk).record,
    ]);
    await removePinKeptForFoundAccounts();
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expect(foundRecordsOf('orphan-a')).toEqual(records);
    expect(await slotState('orphan-a', orphan.address)).toBe('key-matches');

    const result = await BackupService.restoreBackup(uri, PASSWORD, {});

    expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
      ['file-1', 'added'],
      ['orphan-a', 'added-new-id'],
    ]);
    const storedId = result.records[1].storedId!;
    expect(storedId).not.toBe('orphan-a');
    expect(foundRecordsOf('orphan-a')).toEqual(records);
    await setNewPin();
    expect(foundRecordsOf('orphan-a')).toEqual(records);
    await expectKey('file-1', one.sk);
    await expectKey(storedId, orphan.sk);
    expect((await AccountSecureStorage.readAccountListStrict()).sort()).toEqual(
      ['file-1', storedId].sort()
    );
  });

  it('I4: ordinary restore after the unknown-PIN exit protects empty found slots for keyed and watch records', async () => {
    const ids = ['orphan-a', 'orphan-w'];
    const orphans = await foundKeysDevice({ formatA: ids, registryOnly: true });
    await removePinKeptForFoundAccounts();
    for (const id of ids) mockPlatform.__secure.delete(SECRET(id));
    const records = () =>
      Object.fromEntries(ids.map((id) => [id, foundRecordsOf(id)]));
    const before = records();
    const watch = {
      ...standard('orphan-w').record,
      type: AccountType.WATCH,
      mnemonic: undefined,
    } as BackupAccountData;
    const uri = await backupFile([
      standard('orphan-a', orphans['orphan-a'].sk).record,
      watch,
    ]);

    const result = await BackupService.restoreBackup(uri, PASSWORD, {});

    expect(result.records.map((r) => [r.id, r.outcome])).toEqual(
      ids.map((id) => [id, 'added-new-id'])
    );
    for (const record of result.records)
      expect(record.storedId).not.toBe(record.id);
    expect(records()).toEqual(before);
    await setNewPin();
    expect(records()).toEqual(before);
    for (const id of ids) {
      expect(mockPlatform.__secure.has(SECRET(id))).toBe(false);
      expect(mockPlatform.__secure.has(LEGACY(id))).toBe(false);
    }
    await expectKey(result.records[0].storedId!, orphans['orphan-a'].sk);
    expect((await AccountSecureStorage.readAccountListStrict()).sort()).toEqual(
      result.records.map((r) => r.storedId!).sort()
    );
  });

  it('I5: on a device with a PIN an ordinary restore keeps a matching found key in place', async () => {
    const { formatA } = await pinDeviceWithTwoOrphans();
    const result = await restoreAccounts([
      standard(formatA.id, formatA.sk).record,
    ]);
    expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
      ['orphan-a', 'added-in-place'],
    ]);
  });
});
