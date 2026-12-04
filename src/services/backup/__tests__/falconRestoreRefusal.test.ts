// A backup holding post-quantum accounts, opened on a device that can't use
// them (its Falcon self-test failed, or the native module is missing), is
// refused before the old PIN is removed and before anything is written. The
// message says the file is intact, that nothing on this device was changed,
// and which accounts need post-quantum support; it never reads like a damaged
// file or a wrong password. Each case loads the app's modules in a fresh
// registry so the self-test runs against the broken native module. Real
// storage, wallet service, encryption and restorers; only the platform layer,
// the file system and the fresh-auth gate are faked.
//
// SECURITY NOTE: throwaway keys only; nothing is logged.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const secure = new Map<string, string>();
  const kv = new Map<string, string>();
  return {
    __secure: secure,
    __kv: kv,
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
    deviceId: { getDeviceId: async () => 'falcon-refusal-device' },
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
    multiGet: jest.fn(async (keys: string[]) => keys.map((k) => [k, null])),
    getAllKeys: jest.fn(async () => []),
  },
}));

jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));

jest.mock('@/services/secure/freshAuth', () => {
  class FreshAuthError extends Error {}
  return { FreshAuthError, consumeFreshAuth: jest.fn() };
});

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
import { deriveFalcon } from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { AccountType } from '@/types/wallet';
import type { BackupAccountData } from '../types';

type NativeModule = typeof import('@algorandfoundation/react-native-falcon');
type BackupModule = typeof import('../index');
type EncryptionModule = typeof import('../encryption');
type StorageModule = typeof import('@/services/secure/AccountSecureStorage');
type WalletModule = typeof import('@/services/wallet');
type PlatformModule = {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
};

const NATIVE = '@algorandfoundation/react-native-falcon';
const PASSWORD = 'correct horse battery staple backup!';
const now = () => new Date().toISOString();
const hexOfAddress = (address: string) =>
  Buffer.from(algosdk.decodeAddress(address).publicKey).toString('hex');

function standardRecord(id: string): BackupAccountData {
  const kp = algosdk.generateAccount();
  const address = kp.addr.toString();
  return {
    id,
    address,
    publicKey: hexOfAddress(address),
    type: AccountType.STANDARD,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: now(),
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    hasBackup: true,
  } as BackupAccountData;
}

function falconRecord(id: string, label?: string): BackupAccountData {
  const entropy = algosdk.generateAccount().sk.slice(0, 32);
  const d = deriveFalcon(entropy);
  return {
    id,
    address: d.address,
    publicKey: hexOfAddress(d.address),
    type: AccountType.FALCON,
    ...(label !== undefined ? { label } : {}),
    color: '#000000',
    isHidden: false,
    createdAt: now(),
    mnemonic: algosdk.mnemonicFromSeed(entropy),
    scheme: 'f1',
    salt: d.salt,
    hasBackup: true,
  } as unknown as BackupAccountData;
}

/** Loads the app's modules in a fresh registry with the broken device. */
async function onBrokenDevice(
  breakDevice: () => void,
  fn: (m: {
    backup: BackupModule;
    encryption: EncryptionModule;
    storage: StorageModule;
    wallet: WalletModule;
    platform: PlatformModule;
  }) => Promise<void>
): Promise<void> {
  await jest.isolateModulesAsync(async () => {
    breakDevice();
    await fn({
      backup: require('../index') as BackupModule,
      encryption: require('../encryption') as EncryptionModule,
      storage: require('@/services/secure/AccountSecureStorage'),
      wallet: require('@/services/wallet') as WalletModule,
      platform: require('@/platform') as PlatformModule,
    });
  });
}

const selfTestFails = () => {
  const native = require(NATIVE) as NativeModule;
  const orig = native.falcon1024.generateKey;
  jest
    .spyOn(native.falcon1024, 'generateKey')
    .mockImplementation(() => orig(new Uint8Array(32).fill(9)));
};

const moduleMissing = () => {
  jest.doMock(NATIVE, () => {
    throw new Error('native module not linked');
  });
};

let named: BackupAccountData;
let unnamed: BackupAccountData;
let ACCOUNTS: BackupAccountData[];

beforeAll(async () => {
  // The records are built on a device that can use post-quantum accounts.
  expect((await runFalconSelfTest()).ok).toBe(true);
  named = falconRecord('pq-named', 'Savings PQ');
  unnamed = falconRecord('pq-unnamed');
  ACCOUNTS = [standardRecord('std'), named, unnamed];
});

beforeEach(() => {
  mockFiles.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.dontMock(NATIVE);
  jest.restoreAllMocks();
});

describe.each([
  ['the self-test failed', selfTestFails],
  ['the native module is missing', moduleMissing],
])('a device where %s', (_name, breakDevice) => {
  it('refuses the restore with the post-quantum copy, before the old PIN is removed or anything is written', async () => {
    await onBrokenDevice(
      breakDevice,
      async ({ backup, encryption, storage, wallet, platform }) => {
        const envelope = await encryption.encryptBackup(
          JSON.stringify({
            version: 1,
            createdAt: now(),
            appVersion: '9.9.9',
            accounts: ACCOUNTS,
            settings: {},
            friends: [],
            experimental: {},
          }),
          PASSWORD,
          { postQuantum: true } as never
        );
        mockFiles.set('file:///pq', JSON.stringify(envelope));

        const before = JSON.stringify([
          [...platform.__secure.entries()],
          [...platform.__kv.entries()],
        ]);
        const S = storage.AccountSecureStorage;
        const spies = [
          jest.spyOn(S, 'storeAccountForRestore'),
          jest.spyOn(S, 'storeKeylessAccountForRestore'),
          jest
            .spyOn(S, 'removeCredentialForForgottenPin')
            .mockResolvedValue(undefined),
          jest.spyOn(wallet.MultiAccountWalletService, 'mergeRestoredAccounts'),
        ];

        const restoreError = await backup.BackupService.restoreBackup(
          'file:///pq',
          PASSWORD,
          { removeOldPin: true }
        ).catch((e: unknown) => e);
        const previewError = await backup.BackupService.validateBackupFile(
          'file:///pq',
          PASSWORD
        ).catch((e: unknown) => e);

        for (const error of [restoreError, previewError]) {
          expect(error).toMatchObject({ code: 'POST_QUANTUM_UNAVAILABLE' });
          const message = (error as Error).message;
          expect(message).toContain('intact');
          expect(message).toContain('nothing on this device was changed');
          expect(message).toContain('Savings PQ');
          expect(message).toContain(unnamed.address.slice(0, 6));
          expect(message).toContain(unnamed.address.slice(-4));
          expect(message).not.toMatch(/damaged|corrupt|altered|password/i);
          // The standard account needs no post-quantum support.
          expect(message).not.toContain('std');
        }
        for (const spy of spies) expect(spy).not.toHaveBeenCalled();
        expect(
          JSON.stringify([
            [...platform.__secure.entries()],
            [...platform.__kv.entries()],
          ])
        ).toBe(before);
      }
    );
  });

  it('restores a file whose post-quantum records carry no key: they come back as Watch Only', async () => {
    await onBrokenDevice(breakDevice, async ({ backup, encryption }) => {
      const flagged = {
        ...named,
        mnemonic: undefined,
        withoutKey: true,
      } as unknown as BackupAccountData;
      const envelope = await encryption.encryptBackup(
        JSON.stringify({
          version: 1,
          createdAt: now(),
          appVersion: '9.9.9',
          accounts: [standardRecord('std'), flagged],
          settings: {},
          friends: [],
          experimental: {},
          incomplete: {
            leftOut: [
              {
                address: named.address,
                label: 'Savings PQ',
                reason: 'key-unreadable',
              },
            ],
          },
        }),
        PASSWORD,
        { postQuantum: true, incomplete: true } as never
      );
      mockFiles.set('file:///pq-flagged', JSON.stringify(envelope));

      const result = await backup.BackupService.restoreBackup(
        'file:///pq-flagged',
        PASSWORD
      );
      expect(result.records.find((r) => r.id === 'pq-named')?.withoutKey).toBe(
        'watch-only'
      );
    });
  });
});
