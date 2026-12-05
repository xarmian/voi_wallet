// The forgotten-PIN restore on a device with found keys: the removal unlists a
// listed found key and the restore runs. A backup record that carries a found
// key's id is stored under a fresh id, so the found slot, its metadata and its
// registry entry stay byte-identical, through the restore and the next
// setupPin. And the consent copy for a device with found accounts. Real
// storage, wallet service, encryption and restorers; only the platform layer
// and the file system are faked.
//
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
import {
  readFoundAccountsSummary,
  scanFoundAccounts,
} from '@/services/secure/foundAccounts';
import { idsNeedingScan } from '@/services/secure/foundAccountsCount';
import { AccountType } from '@/types/wallet';
import {
  LEGACY,
  PIN,
  REGISTRY_KEY,
  SECRET,
  authed,
  boot,
  installPrompter,
  mockPlatform,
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
import {
  FOUND_ACCOUNTS_SENTENCE,
  forgottenPinConsentText,
} from '../forgottenPinCopy';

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

/** A PIN device whose boot quarantined `orphan-v2` (rewrapped under the PIN)
 *  while the account list still names it, from the given list copy only. The
 *  wallet blob is empty and the vault locked. */
async function foundKeyDevice(list: 'primary' | 'legacy') {
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  const orphan = await writeUnboundKey('orphan-v2');
  await AccountSecureStorage.migrateAccountToV2('orphan-v2', PIN, 'pin');
  await boot();
  expect(readRegistry()).toEqual(['orphan-v2']);
  expect(await AccountSecureStorage.readAccountListStrict()).toEqual([
    'orphan-v2',
  ]);
  if (list === 'legacy') {
    mockPlatform.__secure.set(LIST_KEY, mockPlatform.__kv.get(LIST_KEY)!);
    mockPlatform.__kv.delete(LIST_KEY);
  }
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  return orphan;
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
const foundRecords = () => foundRecordsOf('orphan-v2');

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

describe('forgotten-PIN restore beside a listed found key', () => {
  it.each(['primary', 'legacy'] as const)(
    'from a %s account list: the restore runs, a new PIN is set, the restored keys read back, and the found key is kept and reads as unreadable',
    async (list) => {
      await foundKeyDevice(list);
      expect(typeof mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(
        'string'
      );
      const records = foundRecords();
      const one = standard('file-1');
      const two = standard('file-2');
      const uri = await backupFile([one.record, two.record]);

      const result = await BackupService.restoreBackup(uri, PASSWORD, {
        removeOldPin: true,
      });

      expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
        ['file-1', 'added'],
        ['file-2', 'added'],
      ]);
      expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
      await expect(
        AccountSecureStorage.setupPin(NEW_PIN, 'pin')
      ).resolves.toBeUndefined();
      expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);

      SessionKeyVault.set(NEW_PIN, 'pin');
      AccountSecureStorage.clearPrivateKeyCache();
      for (const { record, sk } of [one, two]) {
        const key = await AccountSecureStorage.getPrivateKey(record.id);
        expect(Buffer.from(key).equals(Buffer.from(sk))).toBe(true);
      }
      expect(
        (await AccountSecureStorage.readAccountListStrict()).sort()
      ).toEqual(['file-1', 'file-2']);
      expect((await AccountSecureStorage.getAllAccountIds()).sort()).toEqual([
        'file-1',
        'file-2',
      ]);
      expect(foundRecords()).toEqual(records);

      const { unregister } = installPrompter(true);
      try {
        const summary = await readFoundAccountsSummary();
        expect(summary.unscannedIds).toEqual(['orphan-v2']);
        await expect(
          authed('scan_found_accounts', (cap) =>
            scanFoundAccounts(idsNeedingScan(summary), cap)
          )
        ).resolves.toBeUndefined();
        const after = await readFoundAccountsSummary();
        expect(after.unreadableIds).toEqual(['orphan-v2']);
        expect(after.rows).toEqual([]);
      } finally {
        unregister();
      }
      expect(foundRecords()).toEqual(records);
    }
  );

  it.each(['primary', 'legacy'] as const)(
    'from a %s account list: a backup record with the found key id and phrase is stored under a fresh id, and the found records stay identical through setupPin',
    async (list) => {
      const orphan = await foundKeyDevice(list);
      const records = foundRecords();
      expect(typeof records.slot).toBe('string');
      const one = standard('file-1');
      const found = standard('orphan-v2', orphan.sk);
      expect(found.record.address).toBe(orphan.address);
      const uri = await backupFile([one.record, found.record]);

      const result = await BackupService.restoreBackup(uri, PASSWORD, {
        removeOldPin: true,
      });

      expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
        ['file-1', 'added'],
        ['orphan-v2', 'added-new-id'],
      ]);
      const storedId = result.records[1].storedId!;
      expect(typeof storedId).toBe('string');
      expect(storedId).not.toBe('orphan-v2');
      expect(foundRecords()).toEqual(records);
      expect(await AccountSecureStorage.hasPinStrict()).toBe(false);

      await setNewPin();
      expect(foundRecords()).toEqual(records);
      await expectKey('file-1', one.sk);
      await expectKey(storedId, orphan.sk);
      expect(
        (await AccountSecureStorage.readAccountListStrict()).sort()
      ).toEqual(['file-1', storedId].sort());
      expect(readRegistry()).toEqual(['orphan-v2']);
    }
  );

  it('a listed found key whose slot reads without the PIN (key-matches) gets a fresh id, and its records stay identical through setupPin', async () => {
    const { 'orphan-a': orphan } = await foundKeysDevice({
      formatA: ['orphan-a'],
    });
    const records = foundRecordsOf('orphan-a');
    const one = standard('file-1');
    const uri = await backupFile([
      one.record,
      standard('orphan-a', orphan.sk).record,
    ]);

    const result = await BackupService.restoreBackup(uri, PASSWORD, {
      removeOldPin: true,
    });

    // The vault is empty and the PIN gone, and the found slot still reads as
    // this record's key: the in-place route was open to it.
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(await slotState('orphan-a', orphan.address)).toBe('key-matches');
    expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
      ['file-1', 'added'],
      ['orphan-a', 'added-new-id'],
    ]);
    const storedId = result.records[1].storedId!;
    expect(storedId).not.toBe('orphan-a');
    expect(foundRecordsOf('orphan-a')).toEqual(records);

    await setNewPin();
    expect(foundRecordsOf('orphan-a')).toEqual(records);
    await expectKey(storedId, orphan.sk);
    expect((await AccountSecureStorage.readAccountListStrict()).sort()).toEqual(
      ['file-1', storedId].sort()
    );
  });

  it('a registry-only found key whose slot reads without the PIN gets a fresh id, and its records stay identical through setupPin', async () => {
    const { 'orphan-a': orphan } = await foundKeysDevice({
      formatA: ['orphan-a'],
      registryOnly: true,
    });
    const records = foundRecordsOf('orphan-a');
    const uri = await backupFile([
      standard('file-1').record,
      standard('orphan-a', orphan.sk).record,
    ]);

    const result = await BackupService.restoreBackup(uri, PASSWORD, {
      removeOldPin: true,
    });

    // With the PIN gone and the vault empty, the found slot reads as this
    // record's key: the in-place route was open to it.
    expect(await slotState('orphan-a', orphan.address)).toBe('key-matches');
    expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
      ['file-1', 'added'],
      ['orphan-a', 'added-new-id'],
    ]);
    expect(foundRecordsOf('orphan-a')).toEqual(records);
    await setNewPin();
    expect(foundRecordsOf('orphan-a')).toEqual(records);
    await expectKey(result.records[1].storedId!, orphan.sk);
  });

  it('a mixed backup (a new id, a PIN-wrapped found id, a key-matches found id, a watch record on a found id) leaves every found record identical through setupPin', async () => {
    const orphans = await foundKeysDevice({
      v2: ['orphan-v2', 'orphan-w'],
      formatA: ['orphan-a'],
    });
    const ids = ['orphan-v2', 'orphan-a', 'orphan-w'];
    const before = Object.fromEntries(
      ids.map((id) => [id, foundRecordsOf(id)])
    );
    const one = standard('file-1');
    const watch = {
      ...standard('orphan-w').record,
      type: AccountType.WATCH,
      mnemonic: undefined,
    } as BackupAccountData;
    const uri = await backupFile([
      one.record,
      standard('orphan-v2', orphans['orphan-v2'].sk).record,
      standard('orphan-a', orphans['orphan-a'].sk).record,
      watch,
    ]);

    const result = await BackupService.restoreBackup(uri, PASSWORD, {
      removeOldPin: true,
    });

    expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
      ['file-1', 'added'],
      ['orphan-v2', 'added-new-id'],
      ['orphan-a', 'added-new-id'],
      ['orphan-w', 'added-new-id'],
    ]);
    const after = () =>
      Object.fromEntries(ids.map((id) => [id, foundRecordsOf(id)]));
    expect(after()).toEqual(before);
    await setNewPin();
    expect(after()).toEqual(before);
    await expectKey('file-1', one.sk);
    await expectKey(result.records[1].storedId!, orphans['orphan-v2'].sk);
    await expectKey(result.records[2].storedId!, orphans['orphan-a'].sk);
    const listed = await AccountSecureStorage.readAccountListStrict();
    for (const id of ids) expect(listed).not.toContain(id);
  });

  it('a key-less record of every kind on a registry id whose slot is empty is stored under a fresh id, and that id keeps its metadata and registry entry', async () => {
    const kinds = {
      'found-watch': { type: AccountType.WATCH },
      'found-ledger': {
        type: AccountType.LEDGER,
        deviceId: 'ledger-device',
        derivationIndex: 0,
      },
      'found-signer': {
        type: AccountType.REMOTE_SIGNER,
        signerDeviceId: 'signer-device',
        pairedAt: new Date().toISOString(),
      },
      'found-rekeyed': {
        type: AccountType.REKEYED,
        authAddress: algosdk.generateAccount().addr.toString(),
      },
      'found-flagged': { type: AccountType.STANDARD, withoutKey: true },
      'found-pq-flagged': { type: AccountType.FALCON, withoutKey: true },
    } as const;
    const ids = Object.keys(kinds);
    await foundKeysDevice({ formatA: ids, registryOnly: true });
    // The registry still names each id, but its slot is gone.
    for (const id of ids) mockPlatform.__secure.delete(SECRET(id));
    const before = Object.fromEntries(
      ids.map((id) => [id, foundRecordsOf(id)])
    );
    const one = standard('file-1');
    const keyless = Object.entries(kinds).map(
      ([id, extra]) =>
        ({
          ...standard(id).record,
          mnemonic: undefined,
          ...extra,
        }) as unknown as BackupAccountData
    );
    const uri = await backupFile([one.record, ...keyless]);

    const result = await BackupService.restoreBackup(uri, PASSWORD, {
      removeOldPin: true,
    });

    expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
      ['file-1', 'added'],
      ...ids.map((id) => [id, 'added-new-id']),
    ]);
    for (const record of result.records.slice(1)) {
      expect(record.storedId).not.toBe(record.id);
    }
    expect(
      Object.fromEntries(ids.map((id) => [id, foundRecordsOf(id)]))
    ).toEqual(before);
    const listed = await AccountSecureStorage.readAccountListStrict();
    for (const id of ids) expect(listed).not.toContain(id);
  });
});

describe('forgotten-PIN restore copy', () => {
  const ALL = { total: 2, addable: 2, addableWithKey: 1, notAdded: [] };
  const SOME = {
    total: 3,
    addable: 2,
    addableWithKey: 1,
    notAdded: [{ label: 'Signer', address: 'ADDR' }],
  };
  const LOCKED =
    "Any other key on this phone that's locked with your old PIN, such as an account added after this backup, can't be opened by the app.";
  const ALL_TEXT = `Restore without your PIN? 2 accounts from your backup will be restored, and you'll set a new PIN. ${LOCKED}`;
  const SOME_TEXT = `Restore without your PIN? 2 of the 3 accounts in your backup will be restored, and you'll set a new PIN. The rest are listed below, with the reason. ${LOCKED}`;

  it('without found accounts the consent text is unchanged', () => {
    expect(forgottenPinConsentText(ALL)).toBe(ALL_TEXT);
    expect(forgottenPinConsentText(ALL, false)).toBe(ALL_TEXT);
    expect(forgottenPinConsentText(SOME)).toBe(SOME_TEXT);
    expect(forgottenPinConsentText(SOME, false)).toBe(SOME_TEXT);
  });

  it('with found accounts the sentence follows the text after one space', () => {
    expect(FOUND_ACCOUNTS_SENTENCE).toBe(
      "Accounts found on this phone from an earlier install can only be opened with your old PIN. Once it's removed, they won't open in this app, even if you remember the old PIN later. Recover them from their recovery phrase or a backup instead."
    );
    expect(forgottenPinConsentText(ALL, true)).toBe(
      `${ALL_TEXT} ${FOUND_ACCOUNTS_SENTENCE}`
    );
    expect(forgottenPinConsentText(SOME, true)).toBe(
      `${SOME_TEXT} ${FOUND_ACCOUNTS_SENTENCE}`
    );
  });
});
