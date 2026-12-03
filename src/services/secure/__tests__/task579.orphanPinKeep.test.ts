// A PIN-wrapped key in the quarantine registry still opens only with the
// device's current PIN, so the orphan-PIN cleanup must keep that PIN, and
// setupPin must not replace it. Real AccountSecureStorage, wallet service and
// reconcile; only the platform is in memory.

jest.mock('@/platform', () =>
  require('./fixtures/task478Platform').createTask478Platform()
);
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

import * as platform from '@/platform';
import {
  AccountSecureStorage,
  FoundKeyNeedsPinError,
} from '../AccountSecureStorage';
import {
  clearOrphanPin,
  foundAccountsNeedExistingPin,
  removePinKeptForFoundAccounts,
} from '../orphanPin';
import { SessionKeyVault } from '../SessionKeyVault';
import { readFoundAccountsSummary, scanFoundAccounts } from '../foundAccounts';
import { idsNeedingScan } from '../foundAccountsCount';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  LEGACY,
  PIN,
  REGISTRY_KEY,
  SECRET,
  addLedger,
  addWatch,
  authed,
  boot,
  installPrompter,
  mockPlatform,
  pinDeviceWithTwoOrphans,
  pinWrappedRegistryOnlyOrphan,
  readRegistry,
  resetAll,
  spyDecryptors,
  unlock,
  writeUnboundKey,
} from './fixtures/task478Helpers';

const NEW_PIN = '654321';
const PIN_KEY = 'voi_wallet_pin';
const LIST_KEY = 'voi_account_list';
const JOURNAL_KEY = 'voi_pending_account_creates';

/** Leave `ids` in the quarantine registry only: no account list, no journal. */
function unindex(ids: string[]) {
  const list: string[] = JSON.parse(mockPlatform.__kv.get(LIST_KEY) ?? '[]');
  mockPlatform.__kv.set(
    LIST_KEY,
    JSON.stringify(list.filter((id) => !ids.includes(id)))
  );
  const journal: Record<string, string> = JSON.parse(
    mockPlatform.__kv.get(JOURNAL_KEY) ?? '{}'
  );
  for (const id of ids) delete journal[id];
  mockPlatform.__kv.set(JOURNAL_KEY, JSON.stringify(journal));
}

/** A PIN device whose wallet holds one watch account, plus the given orphans
 *  quarantined by a boot and then left in the registry only. */
async function pinDevice(orphans: { v2?: boolean; formatA?: boolean }) {
  await addWatch();
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  const ids: string[] = [];
  if (orphans.v2) {
    const v2 = await writeUnboundKey('orphan-v2');
    await AccountSecureStorage.migrateAccountToV2(v2.id, PIN, 'pin');
    ids.push(v2.id);
  }
  if (orphans.formatA) ids.push((await writeUnboundKey('orphan-a')).id);
  await boot();
  unlock();
  expect(readRegistry().sort()).toEqual([...ids].sort());
  unindex(ids);
}

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('clearOrphanPin keeps a PIN that a found key needs', () => {
  it('keeps the PIN for a listed PIN-wrapped orphan, with the typed error', async () => {
    const { v2 } = await pinDeviceWithTwoOrphans();
    const slot = mockPlatform.__secure.get(SECRET(v2.id));
    await expect(clearOrphanPin()).rejects.toBeInstanceOf(
      FoundKeyNeedsPinError
    );
    expect(await AccountSecureStorage.hasPinStrict()).toBe(true);
    expect(mockPlatform.__secure.get(SECRET(v2.id))).toBe(slot);
  });

  it('keeps the PIN for a registry-only PIN-wrapped orphan', async () => {
    await pinDevice({ v2: true });
    const slot = mockPlatform.__secure.get(SECRET('orphan-v2'));
    await expect(clearOrphanPin()).rejects.toBeInstanceOf(
      FoundKeyNeedsPinError
    );
    expect(await AccountSecureStorage.hasPinStrict()).toBe(true);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
    expect(readRegistry()).toEqual(['orphan-v2']);
  });

  it('still clears the PIN with no orphan', async () => {
    await pinDevice({});
    await expect(clearOrphanPin()).resolves.toBeUndefined();
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
  });

  it('still clears the PIN with only a device-key orphan', async () => {
    await pinDevice({ formatA: true });
    await expect(clearOrphanPin()).resolves.toBeUndefined();
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
  });
});

describe('deletePin and setupPin', () => {
  it('deletePin refuses under the key mutex while a PIN-wrapped orphan is registered', async () => {
    await pinDevice({});
    const v2 = await writeUnboundKey('late-v2');
    await AccountSecureStorage.migrateAccountToV2(v2.id, PIN, 'pin');
    unindex([v2.id]);
    // Queued ahead of deletePin on the same mutex: the check must see it.
    const registered = AccountSecureStorage.addQuarantinedIds([v2.id]);
    const deleted = AccountSecureStorage.deletePin();
    await registered;
    await expect(deleted).rejects.toBeInstanceOf(FoundKeyNeedsPinError);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
  });

  it('setupPin refuses to replace an existing PIN while a PIN-wrapped orphan exists', async () => {
    await pinDevice({ v2: true });
    const slot = mockPlatform.__secure.get(SECRET('orphan-v2'));
    await expect(
      AccountSecureStorage.setupPin(NEW_PIN, 'pin')
    ).rejects.toBeInstanceOf(FoundKeyNeedsPinError);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
  });

  it('setupPin with no PIN stored is not blocked by a PIN-wrapped orphan', async () => {
    await pinDevice({ v2: true });
    mockPlatform.__secure.delete(PIN_KEY);
    mockPlatform.__kv.delete(PIN_KEY);
    await expect(
      AccountSecureStorage.setupPin(NEW_PIN, 'pin')
    ).resolves.toBeUndefined();
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
  });

  it('setupPin with no PIN stored is not blocked by an unreadable quarantined slot', async () => {
    mockPlatform.__kv.set(REGISTRY_KEY, JSON.stringify(['lost']));
    const read = platform.secureStorage.getItem.bind(platform.secureStorage);
    jest
      .spyOn(platform.secureStorage, 'getItem')
      .mockImplementation((key: string) =>
        key === SECRET('lost')
          ? Promise.reject(new Error('keychain unavailable'))
          : read(key)
      );
    await expect(
      AccountSecureStorage.setupPin(NEW_PIN, 'pin')
    ).resolves.toBeUndefined();
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
  });
});

describe('hasPinWrappedQuarantinedKeyStrict', () => {
  it('fetches each registered slot and decrypts nothing', async () => {
    await pinDevice({ v2: true, formatA: true });
    const reads = spyDecryptors();
    await expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    ).resolves.toBe(true);
    expect(reads.total()).toBe(0);
  });

  it('is false for an empty registry and for a device-key orphan', async () => {
    await expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    ).resolves.toBe(false);
    await pinDevice({ formatA: true });
    await expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    ).resolves.toBe(false);
  });

  it('counts an unparseable slot as PIN-wrapped', async () => {
    mockPlatform.__kv.set(REGISTRY_KEY, JSON.stringify(['torn']));
    mockPlatform.__secure.set(SECRET('torn'), '{"blobs":[{"v');
    await expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    ).resolves.toBe(true);
  });

  it('does not count a slot held only at the legacy location', async () => {
    mockPlatform.__kv.set(REGISTRY_KEY, JSON.stringify(['old']));
    mockPlatform.__secure.set(LEGACY('old'), '{"blobs":[{}]}');
    await expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    ).resolves.toBe(false);
  });

  it('reads every slot concurrently', async () => {
    mockPlatform.__kv.set(REGISTRY_KEY, JSON.stringify(['a', 'b', 'c']));
    let started = 0;
    const release: (() => void)[] = [];
    jest.spyOn(platform.secureStorage, 'getItem').mockImplementation(() => {
      started += 1;
      return new Promise((resolve) => release.push(() => resolve(null)));
    });
    const checking = AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toBe(3);
    release.forEach((go) => go());
    await expect(checking).resolves.toBe(false);
  });

  it('a PIN-wrapped slot counts even when another slot read fails', async () => {
    mockPlatform.__kv.set(REGISTRY_KEY, JSON.stringify(['bad', 'wrapped']));
    mockPlatform.__secure.set(SECRET('wrapped'), '{"blobs":[{}]}');
    const read = platform.secureStorage.getItem.bind(platform.secureStorage);
    jest
      .spyOn(platform.secureStorage, 'getItem')
      .mockImplementation((key: string) =>
        key === SECRET('bad')
          ? Promise.reject(new Error('keychain unavailable'))
          : read(key)
      );
    await expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    ).resolves.toBe(true);
  });

  it('throws when a slot read rejects with no reason', async () => {
    mockPlatform.__kv.set(REGISTRY_KEY, JSON.stringify(['a']));
    jest
      .spyOn(platform.secureStorage, 'getItem')
      .mockReturnValue(Promise.reject(undefined));
    await expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    ).rejects.toBeInstanceOf(Error);
  });

  it('throws when a slot read fails', async () => {
    mockPlatform.__kv.set(REGISTRY_KEY, JSON.stringify(['a']));
    jest
      .spyOn(platform.secureStorage, 'getItem')
      .mockRejectedValue(new Error('keychain unavailable'));
    await expect(
      AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict()
    ).rejects.toThrow();
  });
});

describe('foundAccountsNeedExistingPin', () => {
  it('is true with a PIN and a PIN-wrapped orphan, false once the PIN is gone', async () => {
    await pinDevice({ v2: true });
    await expect(foundAccountsNeedExistingPin()).resolves.toBe(true);
    mockPlatform.__secure.delete(PIN_KEY);
    await expect(foundAccountsNeedExistingPin()).resolves.toBe(false);
  });

  it('is false when a read fails', async () => {
    await pinDevice({ v2: true });
    jest
      .spyOn(platform.secureStorage, 'getItem')
      .mockRejectedValue(new Error('keychain unavailable'));
    await expect(foundAccountsNeedExistingPin()).resolves.toBe(false);
  });

  it('writes nothing', async () => {
    await pinDevice({ v2: true });
    mockPlatform.__state.writes.length = 0;
    await foundAccountsNeedExistingPin();
    expect(mockPlatform.__state.writes).toEqual([]);
  });
});

describe('removePinKeptForFoundAccounts', () => {
  /** A device with no wallet accounts, a PIN and a registry-only orphan. */
  async function zeroAccountDevice() {
    await AccountSecureStorage.setupPin(PIN, 'pin');
    unlock();
    await pinWrappedRegistryOnlyOrphan();
    expect(readRegistry()).toEqual(['orphan-v2']);
    return mockPlatform.__secure.get(SECRET('orphan-v2'));
  }

  it('removes only the PIN: the found slot is byte-identical, and a new PIN can then be set', async () => {
    const slot = await zeroAccountDevice();
    expect(typeof slot).toBe('string');

    await expect(removePinKeptForFoundAccounts()).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
    expect(readRegistry()).toEqual(['orphan-v2']);
    expect(SessionKeyVault.isUnlocked()).toBe(false);

    await expect(
      AccountSecureStorage.setupPin(NEW_PIN, 'pin')
    ).resolves.toBeUndefined();
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
  });

  it('a found-accounts scan under the new PIN reports the found key as unreadable', async () => {
    await zeroAccountDevice();
    await removePinKeptForFoundAccounts();
    await AccountSecureStorage.setupPin(NEW_PIN, 'pin');
    SessionKeyVault.set(NEW_PIN, 'pin');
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
  });

  it('removes the PIN beside Ledger accounts, which hold no key', async () => {
    await AccountSecureStorage.setupPin(PIN, 'pin');
    unlock();
    await addLedger();
    await pinWrappedRegistryOnlyOrphan();
    const slot = mockPlatform.__secure.get(SECRET('orphan-v2'));

    await expect(removePinKeptForFoundAccounts()).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    await AccountSecureStorage.setupPin(NEW_PIN, 'pin');
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
    const wallet = await MultiAccountWalletService.readWalletStrict();
    expect(wallet?.accounts.map((account) => account.id)).toEqual(['ledger-1']);
  });

  it('refuses while the wallet holds a key-bearing account, and changes nothing', async () => {
    const slot = await zeroAccountDevice();
    jest
      .spyOn(MultiAccountWalletService, 'hasKeyBearingAccountStrict')
      .mockResolvedValue(true);
    const remove = jest.spyOn(
      AccountSecureStorage,
      'removeCredentialForForgottenPin'
    );

    await expect(removePinKeptForFoundAccounts()).rejects.toThrow();

    expect(remove).not.toHaveBeenCalled();
    expect(SessionKeyVault.isUnlocked()).toBe(true);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
    expect(mockPlatform.__secure.get(SECRET('orphan-v2'))).toBe(slot);
  });

  it('refuses when the key-bearing check cannot be read', async () => {
    await zeroAccountDevice();
    jest
      .spyOn(MultiAccountWalletService, 'hasKeyBearingAccountStrict')
      .mockRejectedValue(new Error('store unavailable'));

    await expect(removePinKeptForFoundAccounts()).rejects.toThrow();

    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
  });
});
