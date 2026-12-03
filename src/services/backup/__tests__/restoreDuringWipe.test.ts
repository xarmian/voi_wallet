// A full restore and a complete wipe that overlap: the restore must leave no
// account behind on the wiped device (no secret, no wallet blob entry), whether
// the wipe runs while the restore is past its last wipe check but has not yet
// reached the accounts step, or the restore starts while the wipe is running.
// Real AccountSecureStorage + wallet service + performFullRestore; only
// platform storage is in memory.
//
// SECURITY NOTE: key material is throwaway random bytes from algosdk; nothing
// real is used or logged.

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();
// When set, the next AsyncStorage read reports it started, then waits for the
// release before it reads.
let mockHoldNextRead: { entered: () => void; release: Promise<void> } | null =
  null;
// When set, the next AsyncStorage write of this key lands, reports it, then
// waits for the release before it resolves.
let mockHoldWrite: {
  key: string;
  entered: () => void;
  release: Promise<void>;
} | null = null;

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
        mockSecure.set(k, v);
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
      getItem: async (k: string) => {
        const hold = mockHoldNextRead;
        if (hold) {
          mockHoldNextRead = null;
          hold.entered();
          await hold.release;
        }
        return mockKv.has(k) ? mockKv.get(k)! : null;
      },
      setItem: async (k: string, v: string) => {
        mockKv.set(k, v);
        const hold = mockHoldWrite;
        if (hold && hold.key === k) {
          mockHoldWrite = null;
          hold.entered();
          await hold.release;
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
    deviceId: { getDeviceId: async () => 'restore-during-wipe-device' },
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

// BackupService.restoreBackup reads the file, then decrypts it: the read
// returns a fixed envelope, and the decrypt returns what the test supplies,
// when the test releases it.
let mockDecrypt: () => Promise<string> = async () => '';
jest.mock('expo-file-system', () => {
  class Directory {
    get exists() {
      return true;
    }
    async create() {}
  }
  class File {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    async text() {
      return '{"version":2}';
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
jest.mock('../encryption', () => ({
  ...jest.requireActual('../encryption'),
  validateEncryptedBackupFile: (value: unknown) => value,
  decryptBackup: () => mockDecrypt(),
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { PIN_SETUP_PENDING_KEY } from '@/services/secure/pinSetupPending';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountType, ResetRacedError, Wallet } from '@/types/wallet';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { BackupService } from '../index';
import { performFullRestore, restoreAccounts } from '../restorers';
import type { BackupAccountData, BackupSettings } from '../types';

const WALLET_KEY = 'voi_wallet_metadata';
const SECRET_PREFIX = 'voi_account_secret_';

const secretKeys = () =>
  [...mockSecure.keys()].filter((k) => k.startsWith(SECRET_PREFIX));
const wallet = (): Wallet | null => {
  const raw = mockKv.get(WALLET_KEY);
  return raw ? (JSON.parse(raw) as Wallet) : null;
};

function keyed(id: string): BackupAccountData {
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

function restoreFile(account: BackupAccountData) {
  return performFullRestore(
    [account],
    { network: 'voi-mainnet' } as unknown as BackupSettings,
    [],
    {} as Parameters<typeof performFullRestore>[3]
  );
}

/** What the wipe does first: open its window and move the epoch. */
function startWipe() {
  openWipeWindow();
  runWipeResets();
}

/** The stores' part of the wipe, in the order runWipe calls them. */
async function clearStores() {
  await AccountSecureStorage.clearAll();
  await MultiAccountWalletService.clearAllWallets();
}

function deferred() {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { entered, started, release, released };
}

beforeEach(() => {
  mockHoldNextRead = null;
  mockHoldWrite = null;
  mockSecure.clear();
  mockKv.clear();
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  closeWipeWindow();
  jest.restoreAllMocks();
});

describe('a full restore that a complete wipe overlaps', () => {
  it('a wipe that runs before the accounts step leaves no restored account', async () => {
    // The restore passes its wipe check with no window open, then waits on
    // the pin-setup breadcrumb write while a whole wipe runs.
    const hold = deferred();
    mockHoldWrite = {
      key: PIN_SETUP_PENDING_KEY,
      entered: hold.entered,
      release: hold.released,
    };
    const account = keyed('f-1');
    const restoring = restoreFile(account);
    const settled = restoring.catch(() => undefined);
    await hold.started;
    startWipe();
    await clearStores();
    closeWipeWindow();
    hold.release();
    await settled;

    expect(secretKeys()).toEqual([]);
    expect(
      wallet()?.accounts.some((a) => a.address === account.address) ?? false
    ).toBe(false);
    // Refused by the accounts step itself, not only by the later wipe check.
    await expect(restoring).rejects.toBeInstanceOf(ResetRacedError);
  });

  it('a restore that starts inside the wipe window and outlasts it fails before any write', async () => {
    startWipe();
    await clearStores();
    const hold = deferred();
    mockHoldNextRead = { entered: hold.entered, release: hold.released };
    const restoring = performFullRestore(
      [keyed('f-2')],
      { network: 'voi-mainnet' } as unknown as BackupSettings,
      [],
      {} as Parameters<typeof performFullRestore>[3]
    );
    const settled = restoring.catch(() => undefined);
    await hold.started;
    closeWipeWindow();
    hold.release();
    await settled;

    await expect(restoring).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
    expect(secretKeys()).toEqual([]);
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(mockKv.has(PIN_SETUP_PENDING_KEY)).toBe(false);
  });
});

describe('a reset generation captured while the wipe window is open', () => {
  it('refuses the accounts step even after the window closes', async () => {
    openWipeWindow();
    const captured = AccountSecureStorage.getResetGeneration();
    closeWipeWindow();
    // No reset ran: only the in-window capture can refuse the writes.
    const account = keyed('f-3');
    await expect(
      restoreAccounts([account], { resetGeneration: captured })
    ).rejects.toBeInstanceOf(ResetRacedError);
    expect(secretKeys()).toEqual([]);
    expect(
      wallet()?.accounts.some((a) => a.address === account.address) ?? false
    ).toBe(false);
  });
});

describe('a backup restore that a wipe overlaps before it reaches the restore', () => {
  /** The decrypted file, held until the test releases it. */
  function holdDecrypt(account: BackupAccountData) {
    const hold = deferred();
    mockDecrypt = async () => {
      hold.entered();
      await hold.released;
      return JSON.stringify({
        version: 1,
        accounts: [account],
        settings: { network: 'voi-mainnet' },
        friends: [],
        experimental: {},
      });
    };
    return hold;
  }

  function expectNothingWritten() {
    expect(secretKeys()).toEqual([]);
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(mockKv.has(PIN_SETUP_PENDING_KEY)).toBe(false);
  }

  it('with no wipe, the same restore writes the account (control)', async () => {
    const account = keyed('f-6');
    const hold = holdDecrypt(account);
    const restoring = BackupService.restoreBackup('file:///backup', 'pw');
    await hold.started;
    hold.release();
    await restoring;

    expect(secretKeys().length).toBeGreaterThan(0);
    expect(
      wallet()?.accounts.some((a) => a.address === account.address) ?? false
    ).toBe(true);
  });

  it('a restore that starts inside the wipe window and outlasts it writes nothing', async () => {
    startWipe();
    await clearStores();
    const hold = holdDecrypt(keyed('f-4'));
    const restoring = BackupService.restoreBackup('file:///backup', 'pw');
    const settled = restoring.catch(() => undefined);
    await hold.started;
    closeWipeWindow();
    hold.release();
    await settled;

    await expect(restoring).rejects.toMatchObject({
      code: 'RESTORE_FAILED',
      message: expect.stringMatching(/deleted during the restore/),
    });
    expectNothingWritten();
  });

  it('a whole wipe while the file is decrypted leaves nothing behind', async () => {
    const hold = holdDecrypt(keyed('f-5'));
    const restoring = BackupService.restoreBackup('file:///backup', 'pw');
    const settled = restoring.catch(() => undefined);
    await hold.started;
    startWipe();
    await clearStores();
    closeWipeWindow();
    hold.release();
    await settled;

    await expect(restoring).rejects.toMatchObject({
      code: 'RESTORE_FAILED',
      message: expect.stringMatching(/deleted during the restore/),
    });
    expectNothingWritten();
  });
});
