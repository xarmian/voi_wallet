// On a fresh device the accounts are committed first, then the file's settings,
// signer settings, friends and Experimental flags are written. One of those
// writes failing does not fail the restore: the others still run, and the
// result says what was not saved. Runs the real performFullRestore; only
// platform storage and AsyncStorage are in memory. Each test fails one storage
// key, so it proves its own path.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const secure = new Map<string, string>();
  const kv = new Map<string, string>();
  return {
    __secure: secure,
    __kv: kv,
    __reset: () => {
      secure.clear();
      kv.clear();
    },
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: async (k: string) => (secure.has(k) ? secure.get(k)! : null),
      setItem: async (k: string, v: string) => {
        secure.set(k, v);
      },
      deleteItem: async (k: string) => {
        secure.delete(k);
      },
      getItemWithAuth: async (k: string) =>
        secure.has(k) ? secure.get(k)! : null,
    },
    storage: {
      getItem: async (k: string) => (kv.has(k) ? kv.get(k)! : null),
      setItem: async (k: string, v: string) => {
        kv.set(k, v);
      },
      removeItem: async (k: string) => {
        kv.delete(k);
      },
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'restore-settings-device-idfv' },
  };
});

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  // The keys of every write, tried or done, and what a write to one key does
  // before it lands (a throw makes that write fail).
  const attempted: string[] = [];
  const before = new Map<string, () => void>();
  const write = (pairs: [string, string][]) => {
    for (const [k] of pairs) attempted.push(k);
    for (const [k] of pairs) before.get(k)?.();
    for (const [k, v] of pairs) store.set(k, v);
  };
  return {
    __esModule: true,
    __store: store,
    __attempted: attempted,
    __before: before,
    default: {
      getItem: async (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: async (k: string, v: string) => write([[k, v]]),
      removeItem: async (k: string) => {
        store.delete(k);
      },
      multiRemove: async (keys: string[]) => {
        keys.forEach((k) => store.delete(k));
      },
      multiSet: async (pairs: [string, string][]) => write(pairs),
      getAllKeys: async () => Array.from(store.keys()),
    },
  };
});

jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));

import algosdk from 'algosdk';
import * as asyncStorageModule from '@react-native-async-storage/async-storage';
import * as platform from '@/platform';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { PIN_SETUP_PENDING_KEY } from '@/services/secure/pinSetupPending';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import {
  key as WALLPAPER,
  pick,
} from '@/services/theme/__tests__/wallpaperFixtures';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { useExperimentalStore } from '@/store/experimentalStore';
import type { Friend } from '@/types/social';
import { AccountType } from '@/types/wallet';
import { performFullRestore, restoreAccounts } from '../restorers';
import type { BackupAccountData, BackupSettings } from '../types';

const THEME_MODE = '@voi_wallet_theme_mode';
const NETWORK = 'voi_selected_network';
const SIGNER_MODE = '@voi_remote_signer_mode';
const FRIENDS = '@friends/list';
const FLAGS = 'experimental-features';

const {
  __store: asyncStore,
  __attempted: attempted,
  __before: before,
} = asyncStorageModule as unknown as {
  __store: Map<string, string>;
  __attempted: string[];
  __before: Map<string, () => void>;
};
const mockPlatform = platform as unknown as {
  __kv: Map<string, string>;
  __reset: () => void;
};

/** Every write that includes this key fails; writes to other keys land. */
function failWrite(key: string, message = 'disk full') {
  before.set(key, () => {
    throw new Error(message);
  });
}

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

const friends = [
  { envoiName: 'alice.voi' },
  { envoiName: 'bob.voi' },
] as unknown as Friend[];

/** The file's settings; signer settings only when asked for. */
function fileSettings(withSigner = true): BackupSettings {
  return {
    theme: {
      mode: 'dark',
      nftTheme: pick,
      selectedPaletteIndex: 1,
      overlayIntensity: 0.5,
      nftThemeEnabled: true,
      backgroundImageEnabled: true,
    },
    network: 'algorand-mainnet',
    ...(withSigner
      ? {
          remoteSigner: {
            appMode: 'signer',
            signerConfig: null,
            pairedSigners: [],
          },
        }
      : {}),
  } as unknown as BackupSettings;
}

function restore(account = keyed('a-1'), settings = fileSettings()) {
  return performFullRestore([account], settings, friends, {
    swapEnabled: true,
    messagingEnabled: false,
  });
}

/** The account is on the wallet, its own key is stored, and a PIN is due. */
async function expectAccountLanded(account: BackupAccountData) {
  const wallet = await MultiAccountWalletService.getCurrentWallet();
  expect(wallet?.accounts.map((a) => a.address)).toEqual([account.address]);
  const key = await AccountSecureStorage.getPrivateKey(account.id);
  expect(Buffer.from(key.slice(32)).toString('hex')).toBe(account.publicKey);
  expect(mockPlatform.__kv.get(PIN_SETUP_PENDING_KEY)).toBe('true');
}

function expectFriendsAndFlagsSaved() {
  expect(JSON.parse(asyncStore.get(FRIENDS)!)).toEqual(friends);
  expect(JSON.parse(asyncStore.get(FLAGS)!).state).toMatchObject({
    swapEnabled: true,
  });
}

let warn: jest.SpyInstance;

beforeEach(async () => {
  mockPlatform.__reset();
  before.clear();
  asyncStore.clear();
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  await useExperimentalStore.persist.rehydrate();
  useExperimentalStore.setState({
    swapEnabled: false,
    messagingEnabled: false,
    stakingEnabled: false,
  });
  await Promise.resolve();
  asyncStore.clear();
  attempted.length = 0;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  closeWipeWindow();
  jest.restoreAllMocks();
});

describe('a fresh device whose settings, friends or flags cannot be saved', () => {
  it('nothing fails: everything is taken and reported as taken', async () => {
    const account = keyed('a-1');
    const result = await restore(account);

    await expectAccountLanded(account);
    expectFriendsAndFlagsSaved();
    expect(asyncStore.get(THEME_MODE)).toBe('dark');
    expect(asyncStore.get(SIGNER_MODE)).toBe('signer');
    expect(result).toMatchObject({
      freshDevice: true,
      settingsRestored: true,
      friendsCount: 2,
      friendsNotRestored: 0,
      remoteSignerSettingsRestored: true,
    });
  });

  it('the settings write fails: the accounts, signer settings, friends and flags still land', async () => {
    failWrite(NETWORK);
    const account = keyed('a-1');
    const result = await restore(account);

    expect(asyncStore.has(NETWORK)).toBe(false);
    await expectAccountLanded(account);
    expectFriendsAndFlagsSaved();
    expect(asyncStore.get(SIGNER_MODE)).toBe('signer');
    expect(result.records.map((r) => r.outcome)).toEqual(['added']);
    expect(result).toMatchObject({
      freshDevice: true,
      settingsRestored: false,
      friendsCount: 2,
      friendsNotRestored: 0,
      remoteSignerSettingsRestored: true,
    });
  });

  it('the settings failure is logged with addresses redacted', async () => {
    const account = keyed('a-1');
    failWrite(NETWORK, `cannot write ${account.address}`);
    await restore(account);

    const lines = warn.mock.calls.map((args) => args.map(String).join(' '));
    const line = lines.find((l) => l.includes('cannot write'));
    expect(line).toBeDefined();
    expect(line).not.toContain(account.address);
  });

  it('only the wallpaper write fails: the network from the file is saved', async () => {
    failWrite(WALLPAPER);
    const account = keyed('a-1');
    const result = await restore(account);

    expect(attempted).toContain(WALLPAPER);
    expect(asyncStore.has(WALLPAPER)).toBe(false);
    expect(asyncStore.get(NETWORK)).toBe('algorand-mainnet');
    await expectAccountLanded(account);
    expectFriendsAndFlagsSaved();
    expect(result).toMatchObject({
      freshDevice: true,
      settingsRestored: false,
      friendsNotRestored: 0,
    });
  });

  it('the signer settings write fails: the settings are not all restored', async () => {
    failWrite(SIGNER_MODE);
    const result = await restore();

    expect(asyncStore.get(NETWORK)).toBe('algorand-mainnet');
    expectFriendsAndFlagsSaved();
    expect(result).toMatchObject({
      freshDevice: true,
      settingsRestored: false,
      friendsNotRestored: 0,
      remoteSignerSettingsRestored: false,
    });
  });

  it('a file with no signer settings is not a failure', async () => {
    const result = await restore(keyed('a-1'), fileSettings(false));

    expect(attempted).not.toContain(SIGNER_MODE);
    expect(result).toMatchObject({
      freshDevice: true,
      settingsRestored: true,
      friendsNotRestored: 0,
      remoteSignerSettingsRestored: false,
    });
  });

  it('the Experimental flags write fails: the settings are not all restored', async () => {
    failWrite(FLAGS);
    const result = await restore();

    expect(attempted).toContain(FLAGS);
    expect(asyncStore.get(NETWORK)).toBe('algorand-mainnet');
    expect(result).toMatchObject({
      freshDevice: true,
      settingsRestored: false,
      friendsCount: 2,
      friendsNotRestored: 0,
    });
  });

  it('the friends write fails: the settings are restored and the friends are counted as not', async () => {
    failWrite(FRIENDS);
    const result = await restore();

    expect(attempted).toContain(FLAGS);
    expect(result).toMatchObject({
      freshDevice: true,
      settingsRestored: true,
      friendsCount: 0,
      friendsNotRestored: 2,
    });
  });
});

it('a wipe that starts during a settings write that also fails ends the restore, with nothing written after it', async () => {
  before.set(NETWORK, () => {
    openWipeWindow();
    runWipeResets();
    throw new Error('disk full');
  });

  await expect(restore()).rejects.toMatchObject({
    code: 'RESTORE_FAILED',
    message: expect.stringContaining('the wallet was deleted'),
  });
  expect(attempted).toContain(NETWORK);
  for (const key of [SIGNER_MODE, FRIENDS, FLAGS]) {
    expect(attempted).not.toContain(key);
  }
});

it('a device that is not fresh takes accounts only: no settings write is tried and nothing counts as failed', async () => {
  await restoreAccounts([keyed('dev-1')]);
  attempted.length = 0;

  const result = await restore();

  expect(result.records.map((r) => r.outcome)).toEqual(['added']);
  expect(result).toMatchObject({
    freshDevice: false,
    settingsRestored: false,
    friendsCount: 0,
    friendsNotRestored: 0,
  });
  for (const key of [
    THEME_MODE,
    NETWORK,
    WALLPAPER,
    SIGNER_MODE,
    FRIENDS,
    FLAGS,
  ]) {
    expect(attempted).not.toContain(key);
  }
});
