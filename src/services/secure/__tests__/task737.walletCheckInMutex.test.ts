// The found-key storage methods read the wallet inside the key mutex: an id
// that became a wallet account's while the call waited for the mutex is never
// read, restored or deleted as a found key, and a wallet read that fails,
// times out or returns no list reads or deletes nothing.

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
// The PIN and device-key KDFs on node's native crypto, as in the restore
// tests: same bytes as the pure-JS fallback, less CPU time.
jest.mock('react-native-quick-crypto', () => {
  const nodeCrypto = require('crypto');
  return { pbkdf2: nodeCrypto.pbkdf2, scrypt: nodeCrypto.scrypt };
});

import algosdk from 'algosdk';
import {
  AccountSecureStorage,
  FoundAccountNotQuarantinedError,
  type FoundKeyWalletReader,
} from '@/services/secure/AccountSecureStorage';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountStorageError, AccountType } from '@/types/wallet';
import {
  readFoundAccountsSummary,
  removeFoundAccount,
  restoreFoundAccount,
  scanFoundAccounts,
} from '../foundAccounts';
import { idsNeedingScan } from '../foundAccountsCount';
import {
  CANARY_ADDRESS,
  CANARY_MNEMONIC,
  SECRET,
  authed,
  installPrompter,
  mockPlatform,
  pinDeviceWithTwoOrphans,
  readRegistry,
  readScanMap,
  resetAll,
  slotState,
  spyDecryptors,
  writeUnboundKey,
} from './fixtures/task478Helpers';

const mutex = AccountSecureStorage as unknown as {
  runKeyMutationExclusive<T>(task: () => Promise<T>): Promise<T>;
};

let unregister: (() => void) | undefined;
beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  unregister = installPrompter(true).unregister;
});
afterEach(() => {
  unregister?.();
  unregister = undefined;
});

async function scanAll() {
  const summary = await readFoundAccountsSummary();
  const ids = idsNeedingScan(summary);
  if (ids.length > 0)
    await authed('scan_found_accounts', (cap) => scanFoundAccounts(ids, cap));
}

/** Holds the key mutex until `release` is called. */
function holdKeyMutex() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = mutex.runKeyMutationExclusive(() => gate);
  return { release, held };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
}

/** A wallet account under `id` with no slot write: wallet metadata only. */
async function addWalletAccount(
  id: string,
  address: string,
  type: AccountType
) {
  const now = new Date().toISOString();
  const wallet = MultiAccountWalletService as unknown as {
    addAccountToWallet: (meta: unknown, gen: number) => Promise<void>;
  };
  await wallet.addAccountToWallet(
    {
      id,
      address,
      publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
        'hex'
      ),
      type,
      label: 'Wallet',
      color: '#000000',
      isHidden: false,
      createdAt: now,
      importedAt: now,
      lastUsed: now,
      mnemonic: '',
      hasBackup: false,
      backupVerified: false,
    },
    AccountSecureStorage.getResetGeneration()
  );
}

async function walletIds(): Promise<string[]> {
  return (
    (await MultiAccountWalletService.readWalletStrict())?.accounts ?? []
  ).map((account) => account.id);
}

function settle<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error
  );
}

function spyInspect() {
  return jest.spyOn(
    AccountSecureStorage as unknown as {
      inspectSlotUnderOneVaultState: () => Promise<unknown>;
    },
    'inspectSlotUnderOneVaultState'
  );
}

/**
 * A found copy of CANARY_ADDRESS, scanned, and a second slot `restored-new`
 * that reads the same key back: what a restore leaves before its release.
 */
async function foundCopyWithRestoredSlot() {
  const { formatA } = await pinDeviceWithTwoOrphans({
    formatAMnemonic: CANARY_MNEMONIC,
  });
  await scanAll();
  const restored = await writeUnboundKey('restored-new', CANARY_MNEMONIC);
  expect(await slotState(restored.id, CANARY_ADDRESS)).toBe('key-matches');
  return { formatA, newId: restored.id };
}

describe('a wallet account added while the call waits for the key mutex', () => {
  it('remove: refused, and the key, registry and scan map are unchanged', async () => {
    const { formatA } = await pinDeviceWithTwoOrphans();
    await scanAll();
    const before = mockPlatform.__secure.get(SECRET(formatA.id));
    expect(typeof before).toBe('string');
    const scanBefore = readScanMap();
    const storageCall = jest.spyOn(
      AccountSecureStorage,
      'deleteQuarantinedOrphan'
    );

    const blocker = holdKeyMutex();
    const removal = settle(
      authed('remove_found_account', (cap) =>
        removeFoundAccount([formatA.id], cap)
      )
    );
    // removeFoundAccount calls the storage method only after its own wallet
    // read (outside the mutex) returned with no owner for the id, so once the
    // call is seen that read has run against the wallet without the account.
    await until(() => storageCall.mock.calls.length > 0);
    await addWalletAccount(formatA.id, formatA.address, AccountType.STANDARD);
    blocker.release();
    await blocker.held;

    expect(await removal).toBeInstanceOf(FoundAccountNotQuarantinedError);
    expect(mockPlatform.__secure.get(SECRET(formatA.id))).toBe(before);
    expect(readRegistry()).toContain(formatA.id);
    expect(readScanMap()).toEqual(scanBefore);
  });

  it('restore: refused before any key is read, and nothing is created', async () => {
    const { formatA } = await pinDeviceWithTwoOrphans();
    await scanAll();
    const before = mockPlatform.__secure.get(SECRET(formatA.id));
    expect(typeof before).toBe('string');
    const scanBefore = readScanMap();
    const idsBefore = await walletIds();
    const storageCall = jest.spyOn(
      AccountSecureStorage,
      'readQuarantinedKeyForRestore'
    );
    const reads = spyDecryptors();
    // At another address, so nothing else would stop a restore of the key.
    const elsewhere = algosdk.generateAccount().addr.toString();

    const blocker = holdKeyMutex();
    const restoring = settle(
      authed('restore_found_account', (cap) =>
        restoreFoundAccount(formatA.id, formatA.address, cap)
      )
    );
    // restoreFoundAccount calls the storage method only after its own wallet
    // read (outside the mutex) returned with no owner for the id, so once the
    // call is seen that read has run against the wallet without the account.
    await until(() => storageCall.mock.calls.length > 0);
    await addWalletAccount(formatA.id, elsewhere, AccountType.STANDARD);
    blocker.release();
    await blocker.held;

    expect(await restoring).toBeInstanceOf(FoundAccountNotQuarantinedError);
    expect(reads.total()).toBe(0);
    // Only the account this test wrote was added.
    expect((await walletIds()).sort()).toEqual(
      [...idsBefore, formatA.id].sort()
    );
    expect(mockPlatform.__secure.get(SECRET(formatA.id))).toBe(before);
    expect(readRegistry()).toContain(formatA.id);
    expect(readScanMap()).toEqual(scanBefore);
  });

  it('release: an old id the wallet owns is kept, before the new slot is inspected', async () => {
    const { formatA, newId } = await foundCopyWithRestoredSlot();
    const before = mockPlatform.__secure.get(SECRET(formatA.id));
    const scanBefore = readScanMap();
    const inspect = spyInspect();

    const outcome = await AccountSecureStorage.releaseRestoredOrphan(
      formatA.id,
      newId,
      CANARY_ADDRESS,
      async () => [
        { id: formatA.id, address: CANARY_ADDRESS, type: AccountType.STANDARD },
      ]
    );

    expect(outcome).toBe('kept');
    expect(inspect).not.toHaveBeenCalled();
    expect(mockPlatform.__secure.get(SECRET(formatA.id))).toBe(before);
    expect(readRegistry()).toContain(formatA.id);
    expect(readScanMap()).toEqual(scanBefore);
  });
});

describe.each<[string, FoundKeyWalletReader]>([
  [
    'rejects',
    async () => {
      throw new Error('wallet store unavailable');
    },
  ],
  ['resolves to a non-array', async () => null as never],
])('a wallet read that %s', (_name, reader) => {
  it('restore read: refused, no key decrypted, nothing changed', async () => {
    const { formatA } = await pinDeviceWithTwoOrphans();
    await scanAll();
    const before = mockPlatform.__secure.get(SECRET(formatA.id));
    const scanBefore = readScanMap();
    const registryBefore = readRegistry();
    const reads = spyDecryptors();

    const outcome = await settle(
      AccountSecureStorage.readQuarantinedKeyForRestore(
        formatA.id,
        formatA.address,
        reader
      )
    );

    expect(outcome).toBeInstanceOf(AccountStorageError);
    expect((outcome as Error).message).toBe(
      'Wallet accounts could not be read'
    );
    expect(reads.total()).toBe(0);
    expect(mockPlatform.__secure.get(SECRET(formatA.id))).toBe(before);
    expect(readRegistry()).toEqual(registryBefore);
    expect(readScanMap()).toEqual(scanBefore);
  });

  it('delete: refused, no slot read, nothing changed', async () => {
    const { formatA } = await pinDeviceWithTwoOrphans();
    await scanAll();
    const before = mockPlatform.__secure.get(SECRET(formatA.id));
    const scanBefore = readScanMap();
    const registryBefore = readRegistry();
    const reads = spyDecryptors();
    const inspect = spyInspect();

    const outcome = await settle(
      AccountSecureStorage.deleteQuarantinedOrphan(formatA.id, reader)
    );

    expect(outcome).toBeInstanceOf(AccountStorageError);
    expect((outcome as Error).message).toBe(
      'Wallet accounts could not be read'
    );
    expect(reads.total()).toBe(0);
    expect(inspect).not.toHaveBeenCalled();
    expect(mockPlatform.__secure.get(SECRET(formatA.id))).toBe(before);
    expect(readRegistry()).toEqual(registryBefore);
    expect(readScanMap()).toEqual(scanBefore);
  });

  it('release: kept, nothing deleted or recorded', async () => {
    const { formatA, newId } = await foundCopyWithRestoredSlot();
    const before = mockPlatform.__secure.get(SECRET(formatA.id));
    const scanBefore = readScanMap();
    const registryBefore = readRegistry();
    const inspect = spyInspect();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const outcome = await AccountSecureStorage.releaseRestoredOrphan(
      formatA.id,
      newId,
      CANARY_ADDRESS,
      reader
    );

    warn.mockRestore();
    expect(outcome).toBe('kept');
    expect(inspect).not.toHaveBeenCalled();
    expect(mockPlatform.__secure.get(SECRET(formatA.id))).toBe(before);
    expect(readRegistry()).toEqual(registryBefore);
    expect(readScanMap()).toEqual(scanBefore);
  });
});

describe('a wallet read that never answers', () => {
  it('delete: times out as a failed read, nothing changed', async () => {
    const { formatA } = await pinDeviceWithTwoOrphans();
    await scanAll();
    const before = mockPlatform.__secure.get(SECRET(formatA.id));
    const scanBefore = readScanMap();
    const registryBefore = readRegistry();
    const inspect = spyInspect();

    jest.useFakeTimers();
    let outcome: unknown;
    try {
      const settled = settle(
        AccountSecureStorage.deleteQuarantinedOrphan(
          formatA.id,
          () => new Promise<never>(() => {})
        )
      );
      await jest.advanceTimersByTimeAsync(5001);
      outcome = await settled;
    } finally {
      jest.useRealTimers();
    }

    expect(outcome).toBeInstanceOf(AccountStorageError);
    expect((outcome as Error).message).toBe(
      'Wallet accounts could not be read'
    );
    expect(inspect).not.toHaveBeenCalled();
    expect(mockPlatform.__secure.get(SECRET(formatA.id))).toBe(before);
    expect(readRegistry()).toEqual(registryBefore);
    expect(readScanMap()).toEqual(scanBefore);
  });
});
