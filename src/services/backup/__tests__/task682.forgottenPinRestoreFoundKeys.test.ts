// The forgotten-PIN restore on a device whose account list still names a
// PIN-wrapped found key: the removal unlists the key and the restore runs; a
// backup that holds that same id is refused with nothing changed. And the
// consent copy for a device with found accounts. Real storage, wallet service,
// encryption and restorers; only the platform layer and the file system are
// faked.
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
  PIN,
  REGISTRY_KEY,
  SECRET,
  authed,
  boot,
  installPrompter,
  mockPlatform,
  readRegistry,
  resetAll,
  unlock,
  writeUnboundKey,
} from '../../secure/__tests__/fixtures/task478Helpers';
import { BackupService } from '../index';
import { encryptBackup } from '../encryption';
import { BackupError } from '../types';
import type { BackupAccountData } from '../types';
import {
  FOUND_ACCOUNTS_SENTENCE,
  FOUND_KEY_IN_BACKUP_TEXT,
  forgottenPinConsentText,
} from '../forgottenPinCopy';

jest.setTimeout(30000);

const PASSWORD = 'correct horse battery staple backup!';
const NEW_PIN = '654321';
const LIST_KEY = 'voi_account_list';
const METADATA = (id: string) => `voi_account_metadata_${id}`;

function standard(id: string) {
  const kp = algosdk.generateAccount();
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
async function backupFile(accounts: BackupAccountData[]): Promise<string> {
  const envelope = await encryptBackup(
    JSON.stringify({
      version: 1,
      createdAt: new Date().toISOString(),
      appVersion: '9.9.9',
      accounts,
      settings: {},
      friends: [],
      experimental: {},
    }),
    PASSWORD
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
  await writeUnboundKey('orphan-v2');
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
}

/** The found slot, its metadata and the registry, byte for byte. */
const foundRecords = () => ({
  slot: mockPlatform.__secure.get(SECRET('orphan-v2')),
  metadataKv: mockPlatform.__kv.get(METADATA('orphan-v2')),
  metadataSecure: mockPlatform.__secure.get(METADATA('orphan-v2')),
  registry: mockPlatform.__kv.get(REGISTRY_KEY),
});

const snapshot = () => ({
  secure: new Map(mockPlatform.__secure),
  kv: new Map(mockPlatform.__kv),
});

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

  it('a backup holding a record with the found key id is refused with the found-key text, and nothing changed', async () => {
    await foundKeyDevice('primary');
    const before = snapshot();
    const uri = await backupFile([
      standard('file-1').record,
      standard('orphan-v2').record,
    ]);

    const error = await BackupService.restoreBackup(uri, PASSWORD, {
      removeOldPin: true,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BackupError);
    expect((error as BackupError).message).toBe(FOUND_KEY_IN_BACKUP_TEXT);
    expect((error as BackupError).code).toBe('RESTORE_FAILED');
    expect(snapshot()).toEqual(before);
    expect(await AccountSecureStorage.hasPinStrict()).toBe(true);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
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

  it('the found-key refusal text', () => {
    expect(FOUND_KEY_IN_BACKUP_TEXT).toBe(
      'This backup has an account that was found on this phone from an earlier install, and it can only be opened with your old PIN. Nothing was changed, and your old PIN was not removed. Enter your PIN to restore this backup, or recover that account from its recovery phrase.'
    );
  });
});
