// The onboarding exit for a found key whose PIN the user doesn't know: boot
// reconcile quarantines an orphan secret by registry only, so the account list
// may still name it. While the wallet holds no key-bearing account, the exit
// takes such ids off the account list (each copy), then removes the PIN; a
// listed id that is not quarantined still refuses with a class a retry cannot
// change.
// Real AccountSecureStorage, wallet service and reconcile; only the platform is
// in memory.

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
  PinRemovalRefusedError,
} from '../AccountSecureStorage';
import { removePinKeptForFoundAccounts } from '../orphanPin';
import { SessionKeyVault } from '../SessionKeyVault';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountStorageError } from '@/types/wallet';
import {
  PIN,
  REGISTRY_KEY,
  SECRET,
  addLedger,
  addWatch,
  boot,
  mockPlatform,
  readRegistry,
  resetAll,
  unlock,
  writeUnboundKey,
} from './fixtures/task478Helpers';

const PIN_ITEM = 'voi_wallet_pin';
const SALT_ITEM = 'voi_wallet_salt';
const THROTTLE = 'voi_pin_throttle';
const LIST_KEY = 'voi_account_list';
const METADATA = (id: string) => `voi_account_metadata_${id}`;
const CREDENTIAL_ITEMS = [PIN_ITEM, SALT_ITEM, THROTTLE];
const LISTED_REFUSAL = 'The PIN cannot be removed while accounts are listed';

const lockoutRecord = () =>
  JSON.stringify({
    failCount: 2,
    lockoutUntil: null,
    lastFailAt: Date.now(),
  });

/** A pre-credential-salt SALT_KEY (both copies) and a throttle record, so the
 *  removal of each is observable. */
function seedSaltAndThrottle() {
  mockPlatform.__secure.set(SALT_ITEM, 'standalone-salt');
  mockPlatform.__kv.set(SALT_ITEM, 'standalone-salt');
  mockPlatform.__secure.set(THROTTLE, lockoutRecord());
}

/**
 * A PIN device whose boot quarantined `orphan-v2` (rewrapped under the PIN)
 * while leaving it in the account list. The wallet holds the given account, if
 * any. A standalone salt and a throttle record are present. The vault is left
 * unlocked.
 */
async function listedQuarantinedDevice(wallet?: 'watch' | 'ledger') {
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  if (wallet === 'watch') await addWatch();
  if (wallet === 'ledger') await addLedger();
  const orphan = await writeUnboundKey('orphan-v2');
  await AccountSecureStorage.migrateAccountToV2(orphan.id, PIN, 'pin');
  await boot();
  unlock();
  expect(readRegistry()).toEqual(['orphan-v2']);
  expect(await AccountSecureStorage.readAccountListStrict()).toEqual([
    'orphan-v2',
  ]);
  seedSaltAndThrottle();
  return orphan;
}

/** Both stores, every key and value. */
const snapshot = () => ({
  secure: new Map(mockPlatform.__secure),
  kv: new Map(mockPlatform.__kv),
});

/** Every credential copy present before; afterwards exactly those are gone and
 *  every other item in either store, apart from the `also` keys, is
 *  byte-identical. */
function expectOnlyCredentialRemoved(
  before: ReturnType<typeof snapshot>,
  also: string[] = []
) {
  const after = snapshot();
  for (const key of CREDENTIAL_ITEMS) {
    expect(after.secure.has(key)).toBe(false);
    expect(after.kv.has(key)).toBe(false);
  }
  const skipped = [...CREDENTIAL_ITEMS, ...also];
  for (const store of ['secure', 'kv'] as const) {
    const rest = (map: Map<string, string>) =>
      [...map].filter(([key]) => !skipped.includes(key));
    expect(rest(after[store])).toEqual(rest(before[store]));
  }
}

/** Neither account-list read names `id`. The strict read runs first: the
 *  other one migrates a legacy copy. */
async function expectUnlisted(id: string) {
  expect(await AccountSecureStorage.readAccountListStrict()).not.toContain(id);
  expect(await AccountSecureStorage.getAllAccountIds()).not.toContain(id);
}

/** The found slot, its metadata and the registry, byte for byte. */
const foundRecords = () => ({
  slot: mockPlatform.__secure.get(SECRET('orphan-v2')),
  metadataKv: mockPlatform.__kv.get(METADATA('orphan-v2')),
  metadataSecure: mockPlatform.__secure.get(METADATA('orphan-v2')),
  registry: mockPlatform.__kv.get(REGISTRY_KEY),
});

/** Move the account list to the legacy secure-store copy only. */
function legacyListOnly() {
  mockPlatform.__secure.set(LIST_KEY, mockPlatform.__kv.get(LIST_KEY)!);
  mockPlatform.__kv.delete(LIST_KEY);
}

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('removeCredentialForForgottenPin with allowQuarantinedListed', () => {
  it('unlists the quarantined ids, then removes only the PIN, salt and throttle', async () => {
    await listedQuarantinedDevice();
    const before = snapshot();
    const records = foundRecords();
    expect(records.registry).toBe(JSON.stringify(['orphan-v2']));
    expect(before.secure.has(PIN_ITEM)).toBe(true);
    expect(before.secure.has(SALT_ITEM)).toBe(true);
    expect(before.kv.has(SALT_ITEM)).toBe(true);
    expect(before.secure.has(THROTTLE)).toBe(true);
    expect(before.secure.has(SECRET('orphan-v2'))).toBe(true);
    expect(
      before.secure.has(METADATA('orphan-v2')) ||
        before.kv.has(METADATA('orphan-v2'))
    ).toBe(true);

    await expect(
      AccountSecureStorage.removeCredentialForForgottenPin({
        allowQuarantinedListed: true,
        readWalletAccounts: async () => [],
      })
    ).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before, [LIST_KEY]);
    // An empty list is written as removeFromAccountList writes one.
    expect(mockPlatform.__kv.get(LIST_KEY)).toBe('[]');
    expect(mockPlatform.__secure.has(LIST_KEY)).toBe(false);
    expect(foundRecords()).toEqual(records);
    await expectUnlisted('orphan-v2');
  });

  it('unlists from a legacy-only list without creating the primary copy', async () => {
    await listedQuarantinedDevice();
    legacyListOnly();
    const before = snapshot();
    const records = foundRecords();

    await expect(
      AccountSecureStorage.removeCredentialForForgottenPin({
        allowQuarantinedListed: true,
        readWalletAccounts: async () => [],
      })
    ).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before, [LIST_KEY]);
    expect(mockPlatform.__secure.get(LIST_KEY)).toBe('[]');
    expect(mockPlatform.__kv.has(LIST_KEY)).toBe(false);
    expect(foundRecords()).toEqual(records);
    await expectUnlisted('orphan-v2');
  });

  it('unlists from both copies when both exist, keeping the other ids in the legacy copy', async () => {
    await listedQuarantinedDevice();
    mockPlatform.__secure.set(
      LIST_KEY,
      JSON.stringify(['legacy-other', 'orphan-v2'])
    );
    const records = foundRecords();

    await expect(
      AccountSecureStorage.removeCredentialForForgottenPin({
        allowQuarantinedListed: true,
        readWalletAccounts: async () => [],
      })
    ).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expect(mockPlatform.__kv.get(LIST_KEY)).toBe('[]');
    expect(mockPlatform.__secure.get(LIST_KEY)).toBe(
      JSON.stringify(['legacy-other'])
    );
    expect(foundRecords()).toEqual(records);
  });

  it('a kill between the unlist and the PIN delete leaves the PIN; the exit then finishes as today', async () => {
    await listedQuarantinedDevice();
    const records = foundRecords();
    let failed = false;
    mockPlatform.__state.fault = (op, key) => {
      if (op === 'secure.delete' && key === PIN_ITEM && !failed) {
        failed = true;
        return 'reject';
      }
      return undefined;
    };

    const removal = AccountSecureStorage.removeCredentialForForgottenPin({
      allowQuarantinedListed: true,
      readWalletAccounts: async () => [],
    });
    await expect(removal).rejects.toThrow();
    await expect(removal).rejects.not.toBeInstanceOf(PinRemovalRefusedError);
    expect(failed).toBe(true);
    mockPlatform.__state.fault = undefined;

    expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
    expect(await AccountSecureStorage.hasPinStrict()).toBe(true);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
    expect(foundRecords()).toEqual(records);

    await expect(removePinKeptForFoundAccounts()).resolves.toBeUndefined();
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expect(foundRecords()).toEqual(records);
    await expectUnlisted('orphan-v2');
  });

  it.each(['primary', 'legacy'] as const)(
    'a %s list write that fails deletes nothing and is not a refusal',
    async (copy) => {
      await listedQuarantinedDevice();
      if (copy === 'legacy') legacyListOnly();
      const before = snapshot();
      mockPlatform.__state.fault = (op, key) =>
        key === LIST_KEY &&
        op === (copy === 'primary' ? 'kv.set' : 'secure.set')
          ? 'reject'
          : undefined;

      const removal = AccountSecureStorage.removeCredentialForForgottenPin({
        allowQuarantinedListed: true,
        readWalletAccounts: async () => [],
      });
      await expect(removal).rejects.toThrow();
      await expect(removal).rejects.not.toBeInstanceOf(PinRemovalRefusedError);
      mockPlatform.__state.fault = undefined;

      expect(snapshot()).toEqual(before);
      expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
    }
  );

  it('a list write that does not stick deletes nothing and is not a refusal', async () => {
    await listedQuarantinedDevice();
    const before = snapshot();
    // The write resolves but the stored value never changes.
    jest
      .spyOn(platform.storage, 'setItem')
      .mockImplementation(async () => undefined);

    const removal = AccountSecureStorage.removeCredentialForForgottenPin({
      allowQuarantinedListed: true,
      readWalletAccounts: async () => [],
    });
    await expect(removal).rejects.toThrow(AccountStorageError);
    await expect(removal).rejects.not.toBeInstanceOf(PinRemovalRefusedError);

    expect(snapshot()).toEqual(before);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
  });

  it('refuses with the refusal class, deleting nothing, when a listed id is not quarantined', async () => {
    await listedQuarantinedDevice();
    await writeUnboundKey('listed-only');
    expect(readRegistry()).toEqual(['orphan-v2']);
    const before = snapshot();

    const removal = AccountSecureStorage.removeCredentialForForgottenPin({
      allowQuarantinedListed: true,
      readWalletAccounts: async () => [],
    });
    await expect(removal).rejects.toBeInstanceOf(PinRemovalRefusedError);
    await expect(removal).rejects.toThrow(LISTED_REFUSAL);

    expect(snapshot()).toEqual(before);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
  });

  it('refuses, deleting nothing, when the registry is corrupt', async () => {
    await listedQuarantinedDevice();
    mockPlatform.__kv.set(REGISTRY_KEY, '["orphan-v2"');
    const before = snapshot();

    await expect(
      AccountSecureStorage.removeCredentialForForgottenPin({
        allowQuarantinedListed: true,
        readWalletAccounts: async () => [],
      })
    ).rejects.toThrow();

    expect(snapshot()).toEqual(before);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
  });

  it('without the flag, refuses a listed quarantined id exactly as today, deleting nothing', async () => {
    await listedQuarantinedDevice();
    const before = snapshot();

    for (const call of [
      () => AccountSecureStorage.removeCredentialForForgottenPin(),
      () =>
        AccountSecureStorage.removeCredentialForForgottenPin({
          allowQuarantinedListed: false,
        }),
    ]) {
      const removal = call();
      await expect(removal).rejects.toThrow(LISTED_REFUSAL);
      await expect(removal).rejects.toBeInstanceOf(PinRemovalRefusedError);
      await expect(removal).rejects.toBeInstanceOf(AccountStorageError);
    }

    expect(snapshot()).toEqual(before);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
  });

  it.each([undefined, false, true])(
    'with an empty list (flag %s), removes the PIN as today, without reading the registry',
    async (flag) => {
      await AccountSecureStorage.setupPin(PIN, 'pin');
      seedSaltAndThrottle();
      // A corrupt registry is never read while the list is empty.
      mockPlatform.__kv.set(REGISTRY_KEY, 'not json');
      const before = snapshot();

      await expect(
        AccountSecureStorage.removeCredentialForForgottenPin(
          flag === undefined
            ? undefined
            : {
                allowQuarantinedListed: flag,
                ...(flag ? { readWalletAccounts: async () => [] } : {}),
              }
        )
      ).resolves.toBeUndefined();

      expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
      expectOnlyCredentialRemoved(before);
      await expect(
        AccountSecureStorage.removeCredentialForForgottenPin(
          flag === undefined
            ? undefined
            : {
                allowQuarantinedListed: flag,
                ...(flag ? { readWalletAccounts: async () => [] } : {}),
              }
        )
      ).rejects.toThrow(/no PIN to remove/);
    }
  );
});

describe('removePinKeptForFoundAccounts beside a listed quarantined id', () => {
  it('with no wallet accounts, removes the PIN (flag on) and the found slot is untouched', async () => {
    await listedQuarantinedDevice();
    const remove = jest.spyOn(
      AccountSecureStorage,
      'removeCredentialForForgottenPin'
    );
    const before = snapshot();

    await expect(removePinKeptForFoundAccounts()).resolves.toBeUndefined();

    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith({
      allowQuarantinedListed: true,
      readWalletAccounts: expect.any(Function),
    });
    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expectOnlyCredentialRemoved(before, [LIST_KEY]);
    expect(mockPlatform.__kv.get(LIST_KEY)).toBe('[]');
    await expectUnlisted('orphan-v2');
  });

  it.each(['watch', 'ledger'] as const)(
    'with a %s account in the wallet, which holds no key, unlists the found key and removes the PIN',
    async (kind) => {
      await listedQuarantinedDevice(kind);
      const remove = jest.spyOn(
        AccountSecureStorage,
        'removeCredentialForForgottenPin'
      );
      const before = snapshot();
      const records = foundRecords();

      await expect(removePinKeptForFoundAccounts()).resolves.toBeUndefined();

      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith({
        allowQuarantinedListed: true,
        readWalletAccounts: expect.any(Function),
      });
      expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
      expectOnlyCredentialRemoved(before, [LIST_KEY]);
      expect(foundRecords()).toEqual(records);
      await expectUnlisted('orphan-v2');
      const wallet = await MultiAccountWalletService.readWalletStrict();
      expect(wallet?.accounts).toHaveLength(1);
    }
  );

  it("refuses a key-bearing wallet with the refusal class and today's message, deleting nothing", async () => {
    await listedQuarantinedDevice();
    jest
      .spyOn(MultiAccountWalletService, 'hasKeyBearingAccountStrict')
      .mockResolvedValue(true);
    const remove = jest.spyOn(
      AccountSecureStorage,
      'removeCredentialForForgottenPin'
    );
    const before = snapshot();

    const removal = removePinKeptForFoundAccounts();
    await expect(removal).rejects.toBeInstanceOf(PinRemovalRefusedError);
    await expect(removal).rejects.toThrow(
      'The PIN is not removed while accounts hold keys'
    );

    expect(remove).not.toHaveBeenCalled();
    expect(SessionKeyVault.isUnlocked()).toBe(true);
    expect(snapshot()).toEqual(before);
  });

  it('a failed wallet read inside the removal is an ordinary error, deleting nothing', async () => {
    await listedQuarantinedDevice();
    jest
      .spyOn(MultiAccountWalletService, 'readWalletStrict')
      .mockRejectedValue(new Error('store unavailable'));
    const remove = jest.spyOn(
      AccountSecureStorage,
      'removeCredentialForForgottenPin'
    );
    const before = snapshot();

    const removal = removePinKeptForFoundAccounts();
    await expect(removal).rejects.toThrow('store unavailable');
    await expect(removal).rejects.not.toBeInstanceOf(PinRemovalRefusedError);

    expect(remove).toHaveBeenCalledTimes(1);
    expect(snapshot()).toEqual(before);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
  });

  it('a wallet read inside the removal that never answers times out as an ordinary error, deleting nothing', async () => {
    await listedQuarantinedDevice();
    jest
      .spyOn(MultiAccountWalletService, 'readWalletStrict')
      .mockImplementation(() => new Promise<never>(() => {}));
    const before = snapshot();

    jest.useFakeTimers();
    let outcome: unknown;
    try {
      const settled = removePinKeptForFoundAccounts().then(
        () => 'resolved',
        (error: unknown) => error
      );
      await jest.advanceTimersByTimeAsync(5001);
      outcome = await settled;
    } finally {
      jest.useRealTimers();
    }

    expect(outcome).toBeInstanceOf(Error);
    expect(outcome).not.toBeInstanceOf(PinRemovalRefusedError);
    expect((outcome as Error).message).toMatch(/timed out/);
    expect(snapshot()).toEqual(before);
    expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
  });
});
