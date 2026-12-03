// TASK-635: restore refuses a record whose account id is not a valid storage
// key. An id becomes the suffix of secure-store key names (expo-secure-store
// accepts only ^[\w.-]+$), and the pending-create journal and other id-keyed
// maps are plain objects, so an id naming an Object.prototype member
// (__proto__, constructor, ...) is mis-journaled or read as already present.
// Real storage, wallet service, encryption and restorers; only the platform
// layer and the file system are faked.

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
    deviceId: { getDeviceId: async () => 'task635-device-idfv' },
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

import AsyncStorage from '@react-native-async-storage/async-storage';
import algosdk from 'algosdk';
import * as platform from '@/platform';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AccountType } from '@/types/wallet';
import { BackupService } from '../index';
import { encryptBackup } from '../encryption';
import { isRestorableAccountId, validateRetainedKeys } from '../restorers';
import { BackupError } from '../types';
import type { BackupAccountData, VoiBackupFile } from '../types';

const PASSWORD = 'correct horse battery staple backup!';
const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
  __reset: () => void;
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
    label: 'keyed',
    color: '#000000',
    isHidden: false,
    createdAt: new Date().toISOString(),
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    hasBackup: true,
  } as BackupAccountData;
}

/** A watch-only record: it needs no phrase, so only the id can fail it. */
function watch(id: unknown): BackupAccountData {
  const address = algosdk.generateAccount().addr.toString();
  return {
    id,
    address,
    publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
      'hex'
    ),
    type: AccountType.WATCH,
    label: 'watch',
    color: '#000000',
    isHidden: false,
    createdAt: new Date().toISOString(),
  } as unknown as BackupAccountData;
}

function invalidIdError(fn: () => void): BackupError {
  try {
    fn();
  } catch (error) {
    return error as BackupError;
  }
  throw new Error('expected a throw');
}

beforeEach(() => {
  mockPlatform.__reset();
  mockFiles.clear();
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
  jest.clearAllMocks();
});

describe('TASK-635: validateRetainedKeys refuses an id that is not a storage key', () => {
  const bad: [string, unknown][] = [
    ['__proto__', '__proto__'],
    ['constructor', 'constructor'],
    ['toString', 'toString'],
    ['hasOwnProperty', 'hasOwnProperty'],
    ['a/b', 'a/b'],
    ['a b', 'a b'],
    ['the empty string', ''],
    ['a non-string (42)', 42],
  ];

  it.each(bad)(
    'refuses %s with INVALID_FILE_FORMAT and does not name the id',
    (_name, id) => {
      const error = invalidIdError(() => validateRetainedKeys([watch(id)]));
      expect(error).toBeInstanceOf(BackupError);
      expect(error.code).toBe('INVALID_FILE_FORMAT');
      expect(error.message).toBe('Backup contains an invalid account id');
      expect(isRestorableAccountId(id)).toBe(false);
    }
  );

  it('refuses a bad id on a keyed record too', () => {
    const error = invalidIdError(() =>
      validateRetainedKeys([keyed('constructor')])
    );
    expect(error.code).toBe('INVALID_FILE_FORMAT');
  });

  it.each([
    'account_1733200000000_k3j9x0a1b',
    'scanned_1733200000000_abc',
    'legacy.id-1',
  ])('accepts %s', (id) => {
    expect(isRestorableAccountId(id)).toBe(true);
    expect(() => validateRetainedKeys([watch(id)])).not.toThrow();
    expect(() => validateRetainedKeys([keyed(id)])).not.toThrow();
  });
});

describe('TASK-635: the restore entry point writes nothing for a file with a bad id', () => {
  it('a backup whose second record is __proto__ is refused and no record, the valid first one included, is written', async () => {
    const payload: VoiBackupFile = {
      version: 1,
      createdAt: new Date().toISOString(),
      appVersion: '9.9.9',
      accounts: [keyed('account_1733200000000_k3j9x0a1b'), watch('__proto__')],
      settings: {} as VoiBackupFile['settings'],
      friends: [],
      experimental: {} as VoiBackupFile['experimental'],
    };
    const json = JSON.stringify(payload);
    // The bad id value reaches the file, as a hand-edited file would carry it.
    expect(json).toContain('"id":"__proto__"');
    const uri = 'file:///mock/task635.voibackup';
    mockFiles.set(uri, JSON.stringify(await encryptBackup(json, PASSWORD)));

    await expect(
      BackupService.restoreBackup(uri, PASSWORD)
    ).rejects.toMatchObject({
      name: 'BackupError',
      code: 'INVALID_FILE_FORMAT',
      message: 'Backup contains an invalid account id',
    });

    expect([...mockPlatform.__secure.keys()]).toEqual([]);
    expect([...mockPlatform.__kv.keys()]).toEqual([]);
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
    expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
    expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
  });
});
