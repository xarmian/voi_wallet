// A fresh-device restore takes the file's Experimental flags. They take effect
// in the running app at once (the store hydrated at launch and is not read
// again), a later toggle does not write the pre-restore values back over them,
// and the flags a backup does not carry keep this device's values. Runs the
// real performFullRestore; only platform storage and AsyncStorage are in
// memory.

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
    deviceId: { getDeviceId: async () => 'restore-flags-device-idfv' },
  };
});

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    __store: store,
    default: {
      getItem: jest.fn(async (k: string) =>
        store.has(k) ? store.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
      removeItem: jest.fn(async (k: string) => {
        store.delete(k);
      }),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach((k) => store.delete(k));
      }),
      multiSet: jest.fn(async (pairs: [string, string][]) => {
        pairs.forEach(([k, v]) => store.set(k, v));
      }),
      getAllKeys: jest.fn(async () => Array.from(store.keys())),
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
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { useExperimentalStore } from '@/store/experimentalStore';
import { AccountType } from '@/types/wallet';
import { performFullRestore } from '../restorers';
import type {
  BackupAccountData,
  BackupExperimentalFlags,
  BackupSettings,
} from '../types';

const KEY = 'experimental-features';
const asyncStore = (
  asyncStorageModule as unknown as { __store: Map<string, string> }
).__store;
const mockPlatform = platform as unknown as { __reset: () => void };

const DEFAULTS = {
  swapEnabled: false,
  messagingEnabled: false,
  stakingEnabled: false,
  allowUnsupportedNetworks: false,
  showTestNetworks: false,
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

const settings = { network: 'voi-mainnet' } as unknown as BackupSettings;

function restore(flags: BackupExperimentalFlags) {
  return performFullRestore([keyed('a-1')], settings, [], flags);
}

function storedFlags(): Record<string, unknown> {
  const raw = asyncStore.get(KEY);
  if (!raw) throw new Error('no experimental-features record');
  return JSON.parse(raw).state;
}

beforeEach(async () => {
  mockPlatform.__reset();
  asyncStore.clear();
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  await useExperimentalStore.persist.rehydrate();
  useExperimentalStore.setState(DEFAULTS);
  await Promise.resolve();
});

describe('restoring Experimental flags on a fresh device', () => {
  it('the restored flags take effect in the running app without a restart', async () => {
    const result = await restore({
      swapEnabled: true,
      messagingEnabled: true,
      stakingEnabled: true,
    });
    expect(result.freshDevice).toBe(true);
    expect(result.settingsRestored).toBe(true);

    const live = useExperimentalStore.getState();
    expect(live.swapEnabled).toBe(true);
    expect(live.messagingEnabled).toBe(true);
    expect(live.stakingEnabled).toBe(true);
  });

  it('toggling a setting after the restore keeps the restored flags', async () => {
    await restore({
      swapEnabled: true,
      messagingEnabled: false,
      stakingEnabled: true,
    });

    useExperimentalStore.getState().setMessagingEnabled(true);
    await Promise.resolve();

    expect(storedFlags()).toMatchObject({
      swapEnabled: true,
      messagingEnabled: true,
      stakingEnabled: true,
    });
  });

  it('the flags a backup does not carry keep this device values, in the app and on disk', async () => {
    useExperimentalStore.setState({
      allowUnsupportedNetworks: true,
      showTestNetworks: true,
    });
    await Promise.resolve();

    await restore({ swapEnabled: true, messagingEnabled: false });

    const live = useExperimentalStore.getState();
    expect(live.allowUnsupportedNetworks).toBe(true);
    expect(live.showTestNetworks).toBe(true);
    expect(live.swapEnabled).toBe(true);
    expect(live.stakingEnabled).toBe(false);
    expect(storedFlags()).toEqual({
      swapEnabled: true,
      messagingEnabled: false,
      stakingEnabled: false,
      allowUnsupportedNetworks: true,
      showTestNetworks: true,
    });
  });

  it('the device flags come from the saved record, even if the store has not loaded it yet', async () => {
    // The saved record has the developer flags on, while the store in memory
    // still holds its defaults (launch hydration not finished).
    asyncStore.set(
      KEY,
      JSON.stringify({
        state: {
          ...DEFAULTS,
          allowUnsupportedNetworks: true,
          showTestNetworks: true,
        },
        version: 0,
      })
    );
    expect(useExperimentalStore.getState().showTestNetworks).toBe(false);

    await restore({ swapEnabled: true, messagingEnabled: false });

    expect(storedFlags()).toEqual({
      swapEnabled: true,
      messagingEnabled: false,
      stakingEnabled: false,
      allowUnsupportedNetworks: true,
      showTestNetworks: true,
    });
    const live = useExperimentalStore.getState();
    expect(live.allowUnsupportedNetworks).toBe(true);
    expect(live.showTestNetworks).toBe(true);
  });
});
