// The forgotten-PIN removal with the found-key flag, over each kind of id the
// account list can name: a quarantined (vouched) key, a key-less wallet account
// (Ledger, watch, remote signer), a ghost with no secret, a journalled create,
// an unvouched secret. Every read runs inside the key mutex before any write;
// a refusal changes nothing, and a read that fails is an ordinary error.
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

import algosdk from 'algosdk';
import * as platform from '@/platform';
import {
  AccountSecureStorage,
  PinRemovalRefusedError,
} from '../AccountSecureStorage';
import { removePinKeptForFoundAccounts } from '../orphanPin';
import { removeOldPinForRestore } from '@/services/backup/restorers';
import type { BackupAccountData } from '@/services/backup/types';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountStorageError, AccountType } from '@/types/wallet';
import {
  PIN,
  REGISTRY_KEY,
  SECRET,
  addLedger,
  boot,
  mockPlatform,
  pinWrappedRegistryOnlyOrphan,
  readRegistry,
  resetAll,
  unlock,
  writeUnboundKey,
} from './fixtures/task478Helpers';

jest.setTimeout(15000);

const NEW_PIN = '654321';
const PIN_ITEM = 'voi_wallet_pin';
const SALT_ITEM = 'voi_wallet_salt';
const THROTTLE = 'voi_pin_throttle';
const LIST_KEY = 'voi_account_list';
const JOURNAL_KEY = 'voi_pending_account_creates';
const WALLET_KEY = 'voi_wallet_metadata';
const METADATA = (id: string) => `voi_account_metadata_${id}`;
const CREDENTIAL_ITEMS = [PIN_ITEM, SALT_ITEM, THROTTLE];
const LISTED_REFUSAL = 'The PIN cannot be removed while accounts are listed';
const KEYS_REFUSAL = 'The PIN is not removed while accounts hold keys';
const READ_TIMEOUT_MS = 5000;

const readWallet = async () =>
  (await MultiAccountWalletService.readWalletStrict())?.accounts ?? [];

/** The removal with the found-key flag and the wallet reader. */
const remove = (
  extra: Omit<
    NonNullable<
      Parameters<typeof AccountSecureStorage.removeCredentialForForgottenPin>[0]
    >,
    'allowQuarantinedListed'
  > = {}
) =>
  AccountSecureStorage.removeCredentialForForgottenPin({
    allowQuarantinedListed: true,
    readWalletAccounts: readWallet,
    ...extra,
  });

/** A backup record of a STANDARD account whose phrase is in the file. */
function backupRecord(id: string): BackupAccountData {
  const kp = algosdk.generateAccount();
  const address = kp.addr.toString();
  return {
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
}

/** A pre-credential-salt SALT_KEY (both copies) and a throttle record, so the
 *  removal of each is observable. */
function seedSaltAndThrottle() {
  mockPlatform.__secure.set(SALT_ITEM, 'standalone-salt');
  mockPlatform.__kv.set(SALT_ITEM, 'standalone-salt');
  mockPlatform.__secure.set(
    THROTTLE,
    JSON.stringify({ failCount: 2, lockoutUntil: null, lastFailAt: Date.now() })
  );
}

/** A PIN device whose boot quarantined `orphan-v2` (rewrapped under the PIN)
 *  while the account list still names it. The wallet blob is empty. */
async function vouchedDevice() {
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  const orphan = await writeUnboundKey('orphan-v2');
  await AccountSecureStorage.migrateAccountToV2(orphan.id, PIN, 'pin');
  await boot();
  unlock();
  expect(readRegistry()).toEqual(['orphan-v2']);
  expect(await AccountSecureStorage.readAccountListStrict()).toEqual([
    'orphan-v2',
  ]);
  seedSaltAndThrottle();
}

const EXTRA: Record<string, object> = {
  [AccountType.LEDGER]: {
    deviceId: 'ledger-device',
    deviceName: 'Nano',
    derivationIndex: 0,
    derivationPath: "m/44'/283'/0'/0/0",
  },
  [AccountType.REMOTE_SIGNER]: {
    signerDeviceId: 'signer-device',
    pairedAt: new Date().toISOString(),
  },
  [AccountType.REKEYED]: {
    authAddress: algosdk.generateAccount().addr.toString(),
    canSign: false,
  },
};

/** An account of `type` in the wallet blob only. */
async function addBlobAccount(id: string, type: string) {
  const address = algosdk.generateAccount().addr.toString();
  const now = new Date().toISOString();
  const meta = {
    id,
    address,
    publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
      'hex'
    ),
    type,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: now,
    importedAt: now,
    lastUsed: now,
    ...(EXTRA[type] ?? {}),
  };
  const wallet = MultiAccountWalletService as unknown as {
    addAccountToWallet: (meta: unknown, gen: number) => Promise<void>;
  };
  await wallet.addAccountToWallet(
    meta,
    AccountSecureStorage.getResetGeneration()
  );
  return meta;
}

/** A key-less account in the blob AND the account list, as a backup restore
 *  writes one (metadata only, no slot). */
async function addListedKeyless(type: string) {
  const meta = await addBlobAccount(`${type}-1`, type);
  const stored = await AccountSecureStorage.storeKeylessAccountForRestore(
    meta as never,
    AccountSecureStorage.getResetGeneration()
  );
  expect(stored.id).toBe(meta.id);
  return meta;
}

/** Append ids to the primary account list. */
function listAlso(...ids: string[]) {
  const list: string[] = JSON.parse(mockPlatform.__kv.get(LIST_KEY) ?? '[]');
  mockPlatform.__kv.set(LIST_KEY, JSON.stringify([...list, ...ids]));
}

/** Copy the primary account list to the legacy secure-store copy. */
function mirrorLegacyList() {
  mockPlatform.__secure.set(LIST_KEY, mockPlatform.__kv.get(LIST_KEY)!);
}

const listCopies = () => ({
  primary: JSON.parse(mockPlatform.__kv.get(LIST_KEY) ?? 'null'),
  legacy: JSON.parse(mockPlatform.__secure.get(LIST_KEY) ?? 'null'),
});

/** Both stores, every key and value. */
const snapshot = () => ({
  secure: new Map(mockPlatform.__secure),
  kv: new Map(mockPlatform.__kv),
});

/** Credential gone; every other item apart from `also` byte-identical. */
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

/** Nothing changed in either store, and the old PIN still opens. */
async function expectNothingChanged(before: ReturnType<typeof snapshot>) {
  expect(snapshot()).toEqual(before);
  expect(await AccountSecureStorage.verifyPin(PIN)).toBe(true);
}

/** An account's stored metadata item, both copies, byte for byte. */
const metadataOf = (id: string) => ({
  kv: mockPlatform.__kv.get(METADATA(id)),
  secure: mockPlatform.__secure.get(METADATA(id)),
});

/** The found slot, its metadata and the registry, byte for byte. */
const foundRecords = () => ({
  slot: mockPlatform.__secure.get(SECRET('orphan-v2')),
  metadataKv: mockPlatform.__kv.get(METADATA('orphan-v2')),
  metadataSecure: mockPlatform.__secure.get(METADATA('orphan-v2')),
  registry: mockPlatform.__kv.get(REGISTRY_KEY),
});

async function expectRefused(
  removal: Promise<void>,
  message: string = LISTED_REFUSAL
) {
  await expect(removal).rejects.toBeInstanceOf(PinRemovalRefusedError);
  await expect(removal).rejects.toThrow(message);
}

async function expectOrdinaryError(removal: Promise<void>) {
  await expect(removal).rejects.toThrow();
  await expect(removal).rejects.not.toBeInstanceOf(PinRemovalRefusedError);
}

/** Make the secure-store read of `key` reject, or never settle. */
function breakSecureRead(key: string, how: 'reject' | 'hang') {
  const read = platform.secureStorage.getItem.bind(platform.secureStorage);
  jest
    .spyOn(platform.secureStorage, 'getItem')
    .mockImplementation((k: string) =>
      k === key
        ? how === 'reject'
          ? Promise.reject(new Error('keychain unavailable'))
          : new Promise<string | null>(() => {})
        : read(k)
    );
}

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
});

describe('removeCredentialForForgottenPin: the listed population', () => {
  it('a vouched id with an empty blob is unlisted from both copies, and the PIN goes', async () => {
    await vouchedDevice();
    mirrorLegacyList();
    const before = snapshot();
    const records = foundRecords();

    await expect(remove()).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before, [LIST_KEY]);
    expect(listCopies()).toEqual({ primary: [], legacy: [] });
    expect(foundRecords()).toEqual(records);
  });

  it.each([AccountType.LEDGER, AccountType.WATCH, AccountType.REMOTE_SIGNER])(
    'a listed %s account in the blob, beside a vouched id, stays listed; the PIN goes and a new one can be set',
    async (type) => {
      await vouchedDevice();
      const keyless = await addListedKeyless(type);
      mirrorLegacyList();
      expect(listCopies()).toEqual({
        primary: ['orphan-v2', keyless.id],
        legacy: ['orphan-v2', keyless.id],
      });
      const before = snapshot();
      const records = foundRecords();
      const metadataBefore = metadataOf(keyless.id);
      expect(metadataBefore.kv ?? metadataBefore.secure).toBeDefined();
      const blobBefore = await readWallet();
      expect(blobBefore).toEqual([
        expect.objectContaining({ id: keyless.id, type }),
      ]);

      await expect(remove()).resolves.toBeUndefined();

      expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
      expectOnlyCredentialRemoved(before, [LIST_KEY]);
      expect(listCopies()).toEqual({
        primary: [keyless.id],
        legacy: [keyless.id],
      });
      expect(foundRecords()).toEqual(records);

      await expect(
        AccountSecureStorage.setupPin(NEW_PIN, 'pin')
      ).resolves.toBeUndefined();
      expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
      expect(metadataOf(keyless.id)).toEqual(metadataBefore);
      expect(await readWallet()).toEqual(blobBefore);
      expect(await AccountSecureStorage.readAccountListStrict()).toEqual([
        keyless.id,
      ]);
      expect(foundRecords()).toEqual(records);
    }
  );

  it('a listed key-less account whose slot holds key material refuses', async () => {
    await vouchedDevice();
    const keyless = await addListedKeyless(AccountType.LEDGER);
    mockPlatform.__secure.set(
      SECRET(keyless.id),
      mockPlatform.__secure.get(SECRET('orphan-v2'))!
    );
    const before = snapshot();

    await expectRefused(remove());

    await expectNothingChanged(before);
  });

  it('a ghost (listed, no secret, not in the blob or journal) beside a vouched id: both unlisted, and a new PIN can be set', async () => {
    await vouchedDevice();
    listAlso('ghost-1');
    mirrorLegacyList();
    const before = snapshot();
    const records = foundRecords();

    await expect(remove()).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before, [LIST_KEY]);
    expect(listCopies()).toEqual({ primary: [], legacy: [] });
    expect(foundRecords()).toEqual(records);
    await expect(
      AccountSecureStorage.setupPin(NEW_PIN, 'pin')
    ).resolves.toBeUndefined();
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
  });

  it('a ghost whose presence probe fails is an ordinary error, and nothing changed', async () => {
    await vouchedDevice();
    listAlso('ghost-1');
    const before = snapshot();
    breakSecureRead(SECRET('ghost-1'), 'reject');

    await expectOrdinaryError(remove());

    jest.restoreAllMocks();
    await expectNothingChanged(before);
  });

  it('a ghost whose presence probe never answers times out as an ordinary error, and nothing changed', async () => {
    await vouchedDevice();
    listAlso('ghost-1');
    const before = snapshot();
    breakSecureRead(SECRET('ghost-1'), 'hang');

    await expectOrdinaryError(remove());

    jest.restoreAllMocks();
    await expectNothingChanged(before);
  });

  it('a listed id in the pending-creation journal (no secret, not vouched, not in the blob) refuses', async () => {
    await vouchedDevice();
    listAlso('journalled-1');
    mockPlatform.__kv.set(
      JOURNAL_KEY,
      JSON.stringify({ 'journalled-1': 'attempt-token' })
    );
    const before = snapshot();

    await expectRefused(remove());

    await expectNothingChanged(before);
  });

  it('a listed id that is not vouched and whose secret is present refuses', async () => {
    await vouchedDevice();
    await writeUnboundKey('listed-only');
    expect(readRegistry()).toEqual(['orphan-v2']);
    const before = snapshot();

    await expectRefused(remove());

    await expectNothingChanged(before);
  });

  it.each([AccountType.STANDARD, AccountType.FALCON, AccountType.REKEYED])(
    'a %s account in the blob (list non-empty) refuses',
    async (type) => {
      await vouchedDevice();
      await addBlobAccount('keyed-1', type);
      const before = snapshot();

      await expectRefused(remove(), KEYS_REFUSAL);

      await expectNothingChanged(before);
    }
  );

  it('an account of an unknown type in the blob refuses', async () => {
    await vouchedDevice();
    await addBlobAccount('future-1', 'future_type');
    const before = snapshot();

    await expectRefused(remove(), KEYS_REFUSAL);

    await expectNothingChanged(before);
  });

  it('a vouched id that is also in the blob refuses', async () => {
    await vouchedDevice();
    await addLedger('orphan-v2');
    const before = snapshot();

    await expectRefused(remove());

    await expectNothingChanged(before);
  });

  it('a key-bearing account that reaches the blob after the outer checks refuses at the in-mutex read', async () => {
    await vouchedDevice();
    const realRead = MultiAccountWalletService.readWalletStrict.bind(
      MultiAccountWalletService
    );
    const inMutexRead = jest
      .spyOn(MultiAccountWalletService, 'readWalletStrict')
      .mockImplementation(async () => {
        const wallet = await realRead();
        return {
          ...(wallet ?? {}),
          accounts: [{ id: 'late-1', type: AccountType.STANDARD }],
        } as never;
      });
    const before = snapshot();

    await expectRefused(removePinKeptForFoundAccounts(), KEYS_REFUSAL);

    expect(inMutexRead).toHaveBeenCalled();
    jest.restoreAllMocks();
    await expectNothingChanged(before);
  });

  it('a wallet read that fails is an ordinary error, and nothing changed', async () => {
    await vouchedDevice();
    const before = snapshot();

    await expectOrdinaryError(
      remove({
        readWalletAccounts: async () => {
          throw new Error('wallet unavailable');
        },
      })
    );

    await expectNothingChanged(before);
  });

  it('a wallet read that never answers times out as an ordinary error, and nothing changed', async () => {
    await vouchedDevice();
    const before = snapshot();

    jest.useFakeTimers();
    const removal = remove({
      readWalletAccounts: () => new Promise(() => {}),
    });
    const settled = removal.then(
      () => 'resolved' as const,
      (error: unknown) => error
    );
    await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
    jest.useRealTimers();
    const outcome = await settled;

    expect(outcome).toBeInstanceOf(Error);
    expect(outcome).not.toBeInstanceOf(PinRemovalRefusedError);
    expect(String((outcome as Error).message)).toMatch(/timed out/);
    await expectNothingChanged(before);
  });

  it('a restore whose backup holds a listed vouched id unlists it from both copies and removes the PIN, and the found records are kept', async () => {
    await vouchedDevice();
    mirrorLegacyList();
    const before = snapshot();
    const records = foundRecords();

    await expect(
      removeOldPinForRestore([
        backupRecord('file-1'),
        backupRecord('orphan-v2'),
      ])
    ).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before, [LIST_KEY]);
    expect(listCopies()).toEqual({ primary: [], legacy: [] });
    expect(foundRecords()).toEqual(records);
  });

  it('with an empty list (registry only), a restore whose backup holds the registry id removes the PIN as without the flag, and the found records are kept', async () => {
    await AccountSecureStorage.setupPin(PIN, 'pin');
    unlock();
    await pinWrappedRegistryOnlyOrphan();
    seedSaltAndThrottle();
    expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
    expect(readRegistry()).toEqual(['orphan-v2']);
    const before = snapshot();
    const records = foundRecords();

    await expect(
      removeOldPinForRestore([backupRecord('orphan-v2')])
    ).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before);
    expect(foundRecords()).toEqual(records);
  });

  it('a restore whose backup holds a registry-only id, beside a listed vouched id it does not hold, unlists the vouched id and keeps the registry-only records', async () => {
    await vouchedDevice();
    await pinWrappedRegistryOnlyOrphan('orphan-y');
    expect(readRegistry().sort()).toEqual(['orphan-v2', 'orphan-y']);
    expect(await AccountSecureStorage.readAccountListStrict()).toEqual([
      'orphan-v2',
    ]);
    const before = snapshot();
    const registryOnly = () => ({
      slot: mockPlatform.__secure.get(SECRET('orphan-y')),
      metadata: metadataOf('orphan-y'),
      registry: mockPlatform.__kv.get(REGISTRY_KEY),
    });
    const kept = registryOnly();
    expect(typeof kept.slot).toBe('string');

    await expect(
      removeOldPinForRestore([backupRecord('orphan-y')])
    ).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before, [LIST_KEY]);
    expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
    expect(registryOnly()).toEqual(kept);
  });

  it('with an empty list and a corrupt registry, a restore removes the PIN without reading the registry', async () => {
    await AccountSecureStorage.setupPin(PIN, 'pin');
    seedSaltAndThrottle();
    mockPlatform.__kv.set(REGISTRY_KEY, 'not json');
    expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
    const before = snapshot();

    await expect(
      removeOldPinForRestore([backupRecord('file-1')])
    ).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before);
  });

  it('with an empty list, a wallet read that fails is an ordinary error, and nothing changed', async () => {
    await AccountSecureStorage.setupPin(PIN, 'pin');
    seedSaltAndThrottle();
    expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
    const before = snapshot();

    await expectOrdinaryError(
      remove({
        readWalletAccounts: async () => {
          throw new Error('wallet unavailable');
        },
      })
    );

    await expectNothingChanged(before);
  });

  it.each([
    ['accounts is not an array', '{"accounts":{}}'],
    ['unparseable', 'not json'],
  ])(
    'the onboarding exit with an empty list and a wallet blob whose %s fails, and nothing changed',
    async (_label, blob) => {
      await AccountSecureStorage.setupPin(PIN, 'pin');
      seedSaltAndThrottle();
      mockPlatform.__kv.set(WALLET_KEY, blob);
      expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
      const before = snapshot();

      await expectOrdinaryError(removePinKeptForFoundAccounts());

      await expectNothingChanged(before);
    }
  );

  it('with an empty list, a corrupt registry and a Ledger in the blob, removes the PIN as today', async () => {
    await AccountSecureStorage.setupPin(PIN, 'pin');
    await addLedger();
    seedSaltAndThrottle();
    mockPlatform.__kv.set(REGISTRY_KEY, 'not json');
    expect(await AccountSecureStorage.readAccountListStrict()).toEqual([]);
    const before = snapshot();

    await expect(remove()).resolves.toBeUndefined();

    expect(await AccountSecureStorage.hasPinStrict()).toBe(false);
    expectOnlyCredentialRemoved(before);
  });

  it('the flag without a wallet reader throws, and nothing changed', async () => {
    await vouchedDevice();
    const before = snapshot();

    const removal = AccountSecureStorage.removeCredentialForForgottenPin({
      allowQuarantinedListed: true,
    });
    await expect(removal).rejects.toBeInstanceOf(AccountStorageError);
    await expect(removal).rejects.not.toBeInstanceOf(PinRemovalRefusedError);
    await expect(removal).rejects.toThrow('A wallet reader is required');

    await expectNothingChanged(before);
  });

  it('without the flag, a listed id refuses exactly as today, and the other options are ignored', async () => {
    await vouchedDevice();
    const before = snapshot();
    const reader = jest.fn(readWallet);

    for (const call of [
      () => AccountSecureStorage.removeCredentialForForgottenPin(),
      () =>
        AccountSecureStorage.removeCredentialForForgottenPin({
          allowQuarantinedListed: false,
          readWalletAccounts: reader,
        }),
    ]) {
      const removal = call();
      await expect(removal).rejects.toThrow(LISTED_REFUSAL);
      await expect(removal).rejects.toBeInstanceOf(PinRemovalRefusedError);
    }

    expect(reader).not.toHaveBeenCalled();
    await expectNothingChanged(before);
  });
});
