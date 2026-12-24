// Post-quantum accounts in a file backup: a file holding one is written under
// envelope v4, which an app that predates post-quantum accounts refuses at the
// envelope; the account round-trips with its address and salt; a file whose
// post-quantum record doesn't derive its address or salt, or that carries one
// under an older envelope, is refused before the old PIN is removed and before
// anything is written. Real storage, wallet service, collectors, encryption
// and restorers; only the platform layer, the file system and the fresh-auth
// gate are faked.
//
// SECURITY NOTE: throwaway keys only; nothing is logged.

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
    deviceId: { getDeviceId: async () => 'falcon-backup-device' },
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
  return {
    FreshAuthError,
    consumeFreshAuth: jest.fn(),
  };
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
import * as platform from '@/platform';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import {
  deriveFalcon,
  falconSelfTestHooks,
} from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountType } from '@/types/wallet';
import { BackupService } from '../index';
import { decryptBackup, encryptBackup } from '../encryption';
import { BackupError } from '../types';
import { performFullRestore, planRestore, restoreAccounts } from '../restorers';
import * as postQuantumScan from '@/services/wallet/postQuantumScan';
import {
  runSaltScan,
  type SaltScanOptions,
  type SaltScanResult,
} from '@/services/secure/falcon/saltScan';
import { EMPTY_ACCOUNT_STATE } from '@/services/wallet/accountState';
import { useRestoreNoticeStore } from '@/store/restoreNoticeStore';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import type {
  BackupAccountData,
  EncryptedBackupFile,
  VoiBackupFile,
} from '../types';

// These tests derive real keys and encrypt real files, which can pass jest's
// 5 s default on a loaded machine.
jest.setTimeout(30_000);

const PASSWORD = 'correct horse battery staple backup!';
const SECRET = 'voi_account_secret_';
const CAP = { __brand: 'FreshAuthCapability' } as never;
const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
  __reset: () => void;
};

const now = () => new Date().toISOString();
const hexOfAddress = (address: string) =>
  Buffer.from(algosdk.decodeAddress(address).publicKey).toString('hex');

/** The hex of the Falcon public key `entropy` derives. */
const falconKeyHex = (entropy: Uint8Array) =>
  Buffer.from(deriveFalcon(entropy).publicKey).toString('hex');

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

function falconRecord(id: string, label: string | undefined = id) {
  const entropy = algosdk.generateAccount().sk.slice(0, 32);
  const d = deriveFalcon(entropy);
  const record = {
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
  return { record, entropy, address: d.address, salt: d.salt };
}

function payload(
  accounts: BackupAccountData[],
  extra: Partial<VoiBackupFile> = {}
): string {
  return JSON.stringify({
    version: 1,
    createdAt: now(),
    appVersion: '9.9.9',
    accounts,
    settings: {},
    friends: [],
    experimental: {},
    ...extra,
  });
}

let fileSeq = 0;
async function fileOf(
  accounts: BackupAccountData[],
  options: { incomplete?: boolean; postQuantum?: boolean },
  extra: Partial<VoiBackupFile> = {}
): Promise<string> {
  const envelope = await encryptBackup(
    payload(accounts, extra),
    PASSWORD,
    options as never
  );
  const uri = `file:///test/${++fileSeq}`;
  mockFiles.set(uri, JSON.stringify(envelope));
  return uri;
}

async function innerOf(content: string): Promise<VoiBackupFile> {
  return JSON.parse(
    await decryptBackup(JSON.parse(content), PASSWORD)
  ) as VoiBackupFile;
}

function freshDevice() {
  mockPlatform.__reset();
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();
}

/** Every device write a restore could make, watched. */
function watchWrites() {
  const snapshot = () =>
    JSON.stringify([
      [...mockPlatform.__secure.entries()].sort(),
      [...mockPlatform.__kv.entries()].sort(),
    ]);
  const before = snapshot();
  const spies = {
    storeAccountForRestore: jest.spyOn(
      AccountSecureStorage,
      'storeAccountForRestore'
    ),
    storeKeylessAccountForRestore: jest.spyOn(
      AccountSecureStorage,
      'storeKeylessAccountForRestore'
    ),
    removeCredentialForForgottenPin: jest
      .spyOn(AccountSecureStorage, 'removeCredentialForForgottenPin')
      .mockResolvedValue(undefined),
    mergeRestoredAccounts: jest.spyOn(
      MultiAccountWalletService,
      'mergeRestoredAccounts'
    ),
  };
  return {
    expectNone() {
      for (const spy of Object.values(spies)) {
        expect(spy).not.toHaveBeenCalled();
      }
      expect(snapshot()).toBe(before);
    },
  };
}

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

beforeEach(() => {
  freshDevice();
  mockFiles.clear();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  falconSelfTestHooks.record(true);
});

describe('envelope version', () => {
  it('is 4 for a file holding a post-quantum account, complete or not, and unchanged otherwise', async () => {
    expect((await encryptBackup('{}', PASSWORD)).version).toBe(2);
    expect(
      (await encryptBackup('{}', PASSWORD, { incomplete: true })).version
    ).toBe(3);
    const pq = { postQuantum: true } as never;
    const pqIncomplete = { postQuantum: true, incomplete: true } as never;
    expect((await encryptBackup('{}', PASSWORD, pq)).version).toBe(4);
    expect((await encryptBackup('{}', PASSWORD, pqIncomplete)).version).toBe(4);
  });

  it('a backup of a wallet with a post-quantum account is v4; one without stays v2', async () => {
    const s = standardRecord('std');
    await restoreAccounts([s]);
    const plain = await BackupService.createBackup(PASSWORD, CAP);
    expect(JSON.parse(plain.fileContent).version).toBe(2);

    const f = falconRecord('pq');
    await restoreAccounts([f.record]);
    const made = await BackupService.createBackup(PASSWORD, CAP);
    expect(JSON.parse(made.fileContent).version).toBe(4);
    expect(made.incomplete).toBeUndefined();
    // Nothing in the clear names the account or carries a phrase.
    expect(made.fileContent).not.toContain(f.address);
    expect(made.fileContent).not.toContain(
      (f.record as { mnemonic: string }).mnemonic
    );
  });

  it('an app that predates v4 refuses the file at the envelope, and rewriting the version to 3 fails the integrity check, with nothing written', async () => {
    const f = falconRecord('pq');
    const uri = await fileOf([standardRecord('std'), f.record], {
      postQuantum: true,
    } as never);
    const envelope = JSON.parse(mockFiles.get(uri)!) as EncryptedBackupFile;
    expect(envelope.version).toBe(4);

    // The version gate as it stood before v4 (v1, v2 and v3 only).
    const preV4Gate = (parsed: { version: unknown }) => {
      if (
        parsed.version === 1 ||
        parsed.version === 2 ||
        parsed.version === 3
      ) {
        return;
      }
      throw new BackupError(
        `Unsupported backup version: ${String(parsed.version)}`,
        'VERSION_MISMATCH'
      );
    };
    expect(() => preV4Gate(envelope)).toThrow(
      expect.objectContaining({ code: 'VERSION_MISMATCH' })
    );

    const downgraded = `file:///test/downgraded`;
    mockFiles.set(downgraded, JSON.stringify({ ...envelope, version: 3 }));
    const writes = watchWrites();
    await expect(
      BackupService.restoreBackup(downgraded, PASSWORD, { removeOldPin: true })
    ).rejects.toMatchObject({ code: 'INTEGRITY_CHECK_FAILED' });
    writes.expectNone();
  });
});

describe('round trip', () => {
  it('a post-quantum account comes back with the same address and salt, its 32 bytes stored', async () => {
    const f = falconRecord('pq', 'Quantum');
    const s = standardRecord('std');
    await restoreAccounts([s, f.record]);
    // The device record keeps the derived Falcon public key; the file never
    // carries it.
    const device = await MultiAccountWalletService.getCurrentWallet();
    expect(device!.accounts.find((a) => a.id === 'pq')).toMatchObject({
      falconPublicKey: falconKeyHex(f.entropy),
    });
    const made = await BackupService.createBackup(PASSWORD, CAP);
    const inner = await innerOf(made.fileContent);
    const out = inner.accounts.find((a) => a.id === 'pq')!;
    expect(out).toMatchObject({
      type: AccountType.FALCON,
      address: f.address,
      scheme: 'f1',
      salt: f.salt,
      mnemonic: algosdk.mnemonicFromSeed(f.entropy),
    });
    expect(out).not.toHaveProperty('backupVerified');
    expect(out).not.toHaveProperty('falconPublicKey');
    expect(made.fileContent).not.toContain(falconKeyHex(f.entropy));
    expect(JSON.stringify(inner)).not.toContain(falconKeyHex(f.entropy));

    freshDevice();
    const result = await BackupService.restoreBackup(made.fileUri, PASSWORD);
    expect(result.records.map((r) => r.outcome)).toEqual(['added', 'added']);
    expect(result.postQuantumAccountCount).toBe(1);
    expect(result.standardAccountCount).toBe(1);

    const wallet = await MultiAccountWalletService.getCurrentWallet();
    const restored = wallet!.accounts.find((a) => a.id === 'pq')!;
    expect(restored).toMatchObject({
      type: AccountType.FALCON,
      address: f.address,
      scheme: 'f1',
      salt: f.salt,
      label: 'Quantum',
      publicKey: hexOfAddress(f.address),
      backupVerified: false,
      falconPublicKey: falconKeyHex(f.entropy),
    });
    const key = await AccountSecureStorage.getPrivateKey('pq');
    expect(key).toHaveLength(32);
    expect(Buffer.from(key).equals(Buffer.from(f.entropy))).toBe(true);
  });

  it.each([
    ['another account', () => falconKeyHex(falconRecord('other').entropy)],
    ['garbage', () => 'deadbeef'],
    ['not a string', () => 42],
  ])(
    'a file record carrying a Falcon public key (%s) never puts it on the device: the restore stores the key it derives',
    async (_label, value) => {
      const f = falconRecord('pq');
      await restoreAccounts([
        { ...f.record, falconPublicKey: value() } as BackupAccountData,
      ]);
      const wallet = await MultiAccountWalletService.getCurrentWallet();
      expect(wallet!.accounts.find((a) => a.id === 'pq')).toMatchObject({
        address: f.address,
        falconPublicKey: falconKeyHex(f.entropy),
      });
    }
  );

  it('a record added in place over a slot that holds its key stores the key it derives, not the file one', async () => {
    const f = falconRecord('pq');
    await restoreAccounts([f.record]);
    // The wallet blob and metadata go; the slot keeps the key.
    mockPlatform.__kv.clear();
    const result = await restoreAccounts([
      { ...f.record, falconPublicKey: 'ab' } as BackupAccountData,
    ]);
    expect(result.records.map((r) => r.outcome)).toEqual(['added-in-place']);
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    expect(wallet!.accounts.find((a) => a.id === 'pq')).toMatchObject({
      falconPublicKey: falconKeyHex(f.entropy),
    });
  });

  it('an upgrade marker stays on the device: it is never written to the file, and a restore brings none', async () => {
    const f = falconRecord('pq', 'Quantum');
    await restoreAccounts([f.record]);
    await MultiAccountWalletService.addPendingUpgrade('pq', {
      sourceAddress: algosdk.generateAccount().addr.toString(),
      networkId: 'voi-mainnet' as never,
      txId: 'PENDING_TX',
      lastValid: '1100',
    });
    const before = await MultiAccountWalletService.getCurrentWallet();
    expect(before!.accounts.find((a) => a.id === 'pq')).toHaveProperty(
      'pendingUpgrades'
    );

    const made = await BackupService.createBackup(PASSWORD, CAP);
    const inner = await innerOf(made.fileContent);
    const out = inner.accounts.find((a) => a.id === 'pq')!;
    expect(out).not.toHaveProperty('pendingUpgrades');
    expect(JSON.stringify(inner)).not.toContain('PENDING_TX');

    freshDevice();
    await BackupService.restoreBackup(made.fileUri, PASSWORD);
    const after = await MultiAccountWalletService.getCurrentWallet();
    expect(after!.accounts.find((a) => a.id === 'pq')).not.toHaveProperty(
      'pendingUpgrades'
    );
  });

  it('the preview and the forgotten-PIN plan count a post-quantum account as one with a key', async () => {
    const f = falconRecord('pq');
    const uri = await fileOf([f.record], { postQuantum: true } as never);
    const info = await BackupService.validateBackupFile(uri, PASSWORD);
    expect(info.accountTypes).toMatchObject({
      standard: 0,
      watch: 0,
      postQuantum: 1,
    });
    expect(info.restorePlan).toMatchObject({
      total: 1,
      addable: 1,
      addableWithKey: 1,
    });
    expect(planRestore([f.record]).addableWithKey).toBe(1);
  });

  it('dedupe keeps the post-quantum record with its key over a watch record at its address', async () => {
    const f = falconRecord('pq');
    const watch = {
      ...f.record,
      id: 'watch',
      type: AccountType.WATCH,
      mnemonic: undefined,
      scheme: undefined,
      salt: undefined,
    } as unknown as BackupAccountData;
    const result = await restoreAccounts([watch, f.record]);
    expect(result.duplicatesDropped).toBe(1);
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    expect(wallet!.accounts.map((a) => [a.id, a.type])).toEqual([
      ['pq', AccountType.FALCON],
    ]);
  });

  it('a device post-quantum record whose slot is empty takes its key back from the file', async () => {
    const f = falconRecord('pq');
    await restoreAccounts([f.record]);
    mockPlatform.__secure.delete(`${SECRET}pq`);
    AccountSecureStorage.clearPrivateKeyCache();

    const result = await restoreAccounts([f.record]);
    expect(result.records.map((r) => r.outcome)).toEqual(['key-repaired']);
    const key = await AccountSecureStorage.getPrivateKey('pq');
    expect(Buffer.from(key).equals(Buffer.from(f.entropy))).toBe(true);
  });
});

describe('a post-quantum key the wallet cannot export', () => {
  it('an unreadable slot is left out and named (v4, incomplete), and restores as Watch Only', async () => {
    const f = falconRecord('pq', 'Quantum');
    const s = standardRecord('std');
    await restoreAccounts([s, f.record]);
    mockPlatform.__secure.set(`${SECRET}pq`, 'not json');
    AccountSecureStorage.clearPrivateKeyCache();

    const made = await BackupService.createBackup(PASSWORD, CAP);
    expect(JSON.parse(made.fileContent).version).toBe(4);
    expect(made.incomplete?.leftOut).toEqual([
      { address: f.address, label: 'Quantum', reason: 'key-unreadable' },
    ]);
    const inner = await innerOf(made.fileContent);
    const flagged = inner.accounts.find((a) => a.id === 'pq')!;
    expect(flagged.withoutKey).toBe(true);
    expect(flagged.mnemonic).toBeUndefined();
    expect(flagged.type).toBe(AccountType.FALCON);

    freshDevice();
    const result = await BackupService.restoreBackup(made.fileUri, PASSWORD);
    const row = result.records.find((r) => r.id === 'pq')!;
    expect(row.withoutKey).toBe('watch-only');
    expect(result.watchAccountCount).toBe(1);
    const wallet = await MultiAccountWalletService.getCurrentWallet();
    expect(wallet!.accounts.find((a) => a.id === 'pq')?.type).toBe(
      AccountType.WATCH
    );
    expect(mockPlatform.__secure.has(`${SECRET}pq`)).toBe(false);
  });

  it('while Falcon is unavailable the key is left out as unreadable, never written without a flag', async () => {
    const f = falconRecord('pq', 'Quantum');
    await restoreAccounts([f.record]);
    falconSelfTestHooks.record(false);

    const made = await BackupService.createBackup(PASSWORD, CAP);
    expect(JSON.parse(made.fileContent).version).toBe(4);
    expect(made.incomplete?.leftOut).toEqual([
      { address: f.address, label: 'Quantum', reason: 'key-unreadable' },
    ]);
    const inner = await innerOf(made.fileContent);
    expect(inner.accounts[0]).toMatchObject({
      id: 'pq',
      withoutKey: true,
    });
    expect(inner.accounts[0].mnemonic).toBeUndefined();
  });

  it('a locked vault stops the backup before any slot is read', async () => {
    const f = falconRecord('pq');
    await restoreAccounts([f.record]);
    jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(true);
    const inspect = jest.spyOn(AccountSecureStorage, 'inspectSecretSlot');

    await expect(
      BackupService.createBackup(PASSWORD, CAP)
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    expect(inspect).not.toHaveBeenCalled();
    expect([...mockFiles.keys()]).toEqual([]);
  });
});

describe('a file whose post-quantum record does not hold together is refused before any write', () => {
  it.each([
    [
      'its address is another account',
      (r: BackupAccountData) => ({
        ...r,
        address: falconRecord('other').address,
      }),
    ],
    [
      'its salt is not the derived one',
      (r: BackupAccountData) => ({
        ...r,
        salt: ((r as unknown as { salt: number }).salt + 1) % 256,
      }),
    ],
  ])('refuses the whole file when %s', async (_name, alter) => {
    const f = falconRecord('pq');
    const accounts = [standardRecord('std'), alter(f.record)];
    const uri = await fileOf(accounts, { postQuantum: true } as never);
    const writes = watchWrites();

    const error = await BackupService.restoreBackup(uri, PASSWORD, {
      removeOldPin: true,
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'INVALID_FILE_FORMAT' });
    expect((error as Error).message).toMatch(/nothing on this device/);
    writes.expectNone();

    await expect(
      BackupService.validateBackupFile(uri, PASSWORD)
    ).rejects.toMatchObject({ code: 'INVALID_FILE_FORMAT' });
  });

  it.each([
    ['v2 (complete)', { incomplete: false }],
    ['v3 (incomplete)', { incomplete: true }],
  ])(
    'a %s file holding a post-quantum record is refused',
    async (_name, options) => {
      const f = falconRecord('pq');
      const std = standardRecord('std');
      const flagged = {
        ...standardRecord('lost'),
        mnemonic: undefined,
        withoutKey: true,
      } as unknown as BackupAccountData;
      const accounts = options.incomplete
        ? [std, f.record, flagged]
        : [std, f.record];
      const extra = options.incomplete
        ? {
            incomplete: {
              leftOut: [
                {
                  address: flagged.address,
                  label: 'lost',
                  reason: 'key-unreadable' as const,
                },
              ],
            },
          }
        : {};
      const uri = await fileOf(accounts, options, extra);
      expect(JSON.parse(mockFiles.get(uri)!).version).toBe(
        options.incomplete ? 3 : 2
      );
      const writes = watchWrites();

      await expect(
        BackupService.restoreBackup(uri, PASSWORD, { removeOldPin: true })
      ).rejects.toMatchObject({ code: 'INVALID_FILE_FORMAT' });
      writes.expectNone();
      await expect(
        BackupService.validateBackupFile(uri, PASSWORD)
      ).rejects.toMatchObject({ code: 'INVALID_FILE_FORMAT' });
    }
  );

  it('a v4 file without a post-quantum record is refused', async () => {
    const uri = await fileOf([standardRecord('std')], {
      postQuantum: true,
    } as never);
    expect(JSON.parse(mockFiles.get(uri)!).version).toBe(4);
    const writes = watchWrites();

    await expect(
      BackupService.restoreBackup(uri, PASSWORD, { removeOldPin: true })
    ).rejects.toMatchObject({ code: 'INVALID_FILE_FORMAT' });
    writes.expectNone();
  });

  it('a direct full restore refuses a mismatched post-quantum record before any write', async () => {
    const f = falconRecord('pq');
    const bad = { ...f.record, salt: (f.salt + 1) % 256 };
    const writes = watchWrites();
    await expect(
      performFullRestore(
        [standardRecord('std'), bad],
        {} as never,
        [],
        {} as never
      )
    ).rejects.toMatchObject({ code: 'INVALID_FILE_FORMAT' });
    writes.expectNone();
  });
});

describe('an account of a type this version does not know', () => {
  it('stops the backup, naming the account, and writes no file', async () => {
    jest
      .spyOn(MultiAccountWalletService, 'getCurrentWalletConfirmed')
      .mockResolvedValue({
        id: 'w',
        accounts: [
          {
            id: 'mystery',
            address: algosdk.generateAccount().addr.toString(),
            type: 'from_the_future',
            label: 'Mystery',
            publicKey: '',
            createdAt: now(),
            lastUsed: now(),
            isHidden: false,
          },
        ],
      } as never);

    const error = await BackupService.createBackup(PASSWORD, CAP).catch(
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(BackupError);
    expect(error).toMatchObject({ code: 'COLLECTION_FAILED' });
    expect((error as Error).message).toContain('Mystery');
    expect((error as Error).message).toMatch(/can't back up/);
    expect([...mockFiles.keys()]).toEqual([]);
  });
});

describe('the salt scan after a file restore', () => {
  function stubScan() {
    return jest
      .spyOn(postQuantumScan, 'startBackgroundSaltScan')
      .mockResolvedValue(null);
  }

  it('starts once for each post-quantum account the restore added, after the restore', async () => {
    const scan = stubScan();
    const f = falconRecord('pq');
    const g = falconRecord('pq2');
    const result = await performFullRestore(
      [standardRecord('std'), f.record, g.record],
      {} as never,
      [],
      {} as never
    );
    expect(result.postQuantumAccountCount).toBe(2);
    // One after another: the second starts once the first settles.
    await new Promise((resolve) => setImmediate(resolve));
    expect(scan).toHaveBeenCalledTimes(2);
    for (const x of [f, g]) {
      const call = scan.mock.calls.find(([t]) => t.address === x.address)!;
      expect(call[0]).toMatchObject({
        accountId: x.record.id,
        address: x.address,
        salt: x.salt,
        source: 'file',
      });
      expect(
        Buffer.from(call[0].publicKey).equals(
          Buffer.from(deriveFalcon(x.entropy).publicKey)
        )
      ).toBe(true);
    }
  });

  it('scans the restored accounts one after another: at most 4 lookups in flight per network', async () => {
    const inFlight = new Map<string, number>();
    const peak = new Map<string, number>();
    const lookup = async (_address: string, networkId: string) => {
      const now = (inFlight.get(networkId) ?? 0) + 1;
      inFlight.set(networkId, now);
      peak.set(networkId, Math.max(peak.get(networkId) ?? 0, now));
      await new Promise((resolve) => setImmediate(resolve));
      inFlight.set(networkId, inFlight.get(networkId)! - 1);
      return EMPTY_ACCOUNT_STATE;
    };
    const runs: Promise<{ status: string }>[] = [];
    // The second run starts only after the first settles, which takes real
    // time (candidate hashing yields on timers), so wait for it to start
    // rather than for a fixed number of event-loop turns.
    let secondStarted!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    jest
      .spyOn(postQuantumScan, 'startBackgroundSaltScan')
      .mockImplementation(async (target) => {
        const run = runSaltScan({
          publicKey: target.publicKey,
          canonicalSalt: target.salt,
          lookup,
          timeoutMs: 60_000,
        });
        runs.push(run);
        if (runs.length === 2) secondStarted();
        return run;
      });
    await performFullRestore(
      [falconRecord('pq').record, falconRecord('pq2').record],
      {} as never,
      [],
      {} as never
    );
    await bothStarted;
    expect(runs).toHaveLength(2);
    const results = await Promise.all(runs);
    expect(results.map((r) => r.status)).toEqual(['complete', 'complete']);
    expect(peak.size).toBe(2);
    for (const most of peak.values()) expect(most).toBeLessThanOrEqual(4);
  });

  it('starts none for a post-quantum account already on the device', async () => {
    const f = falconRecord('pq');
    await restoreAccounts([f.record]);
    const scan = stubScan();
    const result = await performFullRestore(
      [f.record],
      {} as never,
      [],
      {} as never
    );
    expect(result.records.map((r) => r.outcome)).toEqual(['already-present']);
    expect(scan).not.toHaveBeenCalled();
  });

  it('a scan that fails does not stop the next one', async () => {
    const scan = jest
      .spyOn(postQuantumScan, 'startBackgroundSaltScan')
      .mockRejectedValueOnce(new Error('scan broke'))
      .mockResolvedValue(null);
    await performFullRestore(
      [falconRecord('pq').record, falconRecord('pq2').record],
      {} as never,
      [],
      {} as never
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it('a scan that fails to start never fails the restore', async () => {
    jest
      .spyOn(postQuantumScan, 'startBackgroundSaltScan')
      .mockRejectedValue(new Error('scan broke'));
    const f = falconRecord('pq');
    await expect(
      performFullRestore([f.record], {} as never, [], {} as never)
    ).resolves.toMatchObject({ postQuantumAccountCount: 1 });
  });
});

describe('the file-restore scan queue stops and drains', () => {
  const realStartScan = postQuantumScan.startBackgroundSaltScan;
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const flush = async () => {
    for (let i = 0; i < 50; i++) await tick();
  };
  /**
   * `reached` resolves at the `count`th hit. The candidate hashing yields on
   * timers, so no number of event-loop turns is sure to outlast it.
   */
  const milestone = (count = 1) => {
    let hits = 0;
    let resolve!: () => void;
    const reached = new Promise<void>((done) => {
      resolve = done;
    });
    const hit = () => {
      hits += 1;
      if (hits === count) resolve();
    };
    return { hit, reached };
  };

  /** The real background scan, with the flag on and `run` as the scan. */
  function scanWith(
    run: (options: SaltScanOptions) => Promise<SaltScanResult>
  ) {
    return jest
      .spyOn(postQuantumScan, 'startBackgroundSaltScan')
      .mockImplementation((target) =>
        realStartScan(target, {
          enabled: () => true,
          available: () => true,
          run,
        })
      );
  }

  /** A time box no other timer uses, which holdTimeBox holds. */
  const TIME_BOX_MS = 987_654;

  /**
   * Holds the first scan's time box until `fire()`, so the test ends it with
   * the lookups in flight however slow the machine; other timers run.
   */
  function holdTimeBox() {
    const realSetTimeout = global.setTimeout;
    let held: (() => void) | undefined;
    jest.spyOn(global, 'setTimeout').mockImplementation(((
      callback: () => void,
      delay?: number
    ) => {
      if (delay === TIME_BOX_MS) {
        held = callback;
        return realSetTimeout(() => {}, 0);
      }
      return realSetTimeout(callback, delay);
    }) as never);
    return { fire: () => held!() };
  }

  /** A scan that runs until it is cancelled; `started` resolves as it starts. */
  const untilCancelled = () => {
    const start = milestone();
    const run = jest.fn(
      (options: SaltScanOptions) =>
        new Promise<SaltScanResult>((resolve) => {
          options.signal!.addEventListener('abort', () =>
            resolve({
              status: 'cancelled',
              hits: [],
              durationMs: 1,
              candidateCount: 0,
            })
          );
          start.hit();
        })
    );
    return { run, started: start.reached };
  };

  const twoAccounts = () =>
    performFullRestore(
      [falconRecord('pq').record, falconRecord('pq2').record],
      {} as never,
      [],
      {} as never
    );

  beforeEach(() => {
    useRestoreNoticeStore.getState().dismiss();
  });
  afterEach(() => {
    closeWipeWindow();
    useRestoreNoticeStore.getState().dismiss();
  });

  it('dismissing the notice during scan 1 of 2: scan 2 never starts and nothing is published', async () => {
    const { run, started } = untilCancelled();
    scanWith(run);
    await twoAccounts();
    await started;
    expect(useRestoreNoticeStore.getState().notice?.scans).toHaveLength(1);
    // What the notice's dismiss does: cancel the scans, then clear it.
    postQuantumScan.cancelBackgroundSaltScans();
    useRestoreNoticeStore.getState().dismiss();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });

  /** A background re-run in flight (it shows no notice while it runs). */
  async function runningRescan() {
    const { run, started } = untilCancelled();
    const result = realStartScan(
      {
        accountId: 'rescanned',
        address: 'RESCANNED',
        salt: 1,
        publicKey: new Uint8Array([1]),
        source: 'rescan',
        rescans: 1,
        previousHitCount: 0,
      },
      { enabled: () => true, available: () => true, run }
    );
    await started;
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    const signal = () => run.mock.calls[0][0].signal!;
    return { result, aborted: () => signal().aborted };
  }

  it('a file restore with post-quantum accounts cancels a re-run in flight, then runs its own queue', async () => {
    const rescan = await runningRescan();
    const { run, started } = untilCancelled();
    scanWith(run);
    await twoAccounts();
    expect(rescan.aborted()).toBe(true);
    expect((await rescan.result)?.status).toBe('cancelled');
    // Its own queue was built after the cancel: scan 1 starts.
    await started;
    const rows = useRestoreNoticeStore.getState().notice!.scans;
    expect(rows).toHaveLength(1);
    expect(rows[0].accountId).not.toBe('rescanned');
    postQuantumScan.cancelBackgroundSaltScans();
    await flush();
  });

  it('a file restore with no post-quantum account cancels nothing', async () => {
    const rescan = await runningRescan();
    const cancel = jest.spyOn(postQuantumScan, 'cancelBackgroundSaltScans');
    await performFullRestore(
      [standardRecord('std')],
      {} as never,
      [],
      {} as never
    );
    await flush();
    expect(cancel).not.toHaveBeenCalled();
    expect(rescan.aborted()).toBe(false);
    postQuantumScan.cancelBackgroundSaltScans();
    await rescan.result;
  });

  it('a cancel during scan 1 of 2: scan 2 never starts', async () => {
    const { run, started } = untilCancelled();
    scanWith(run);
    await twoAccounts();
    await started;
    postQuantumScan.cancelBackgroundSaltScans();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(
      useRestoreNoticeStore.getState().notice?.scans.map((s) => s.state)
    ).toEqual(['cancelled']);
  });

  it('a wipe during scan 1 of 2: scan 2 never starts, during the wipe or after it', async () => {
    const { run, started } = untilCancelled();
    scanWith(run);
    await twoAccounts();
    await started;
    openWipeWindow();
    runWipeResets();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    closeWipeWindow();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });

  it('after scan 1 times out, scan 2 starts only once its lookups settle: never more than 4 in flight per network', async () => {
    const inFlight = new Map<string, number>();
    const peak = new Map<string, number>();
    const held: (() => void)[] = [];
    const allHeld = milestone(8);
    const secondScan = milestone(2);
    let hold = true;
    const lookup = async (_address: string, networkId: string) => {
      const now = (inFlight.get(networkId) ?? 0) + 1;
      inFlight.set(networkId, now);
      peak.set(networkId, Math.max(peak.get(networkId) ?? 0, now));
      if (hold) {
        await new Promise<void>((resolve) => {
          held.push(resolve);
          allHeld.hit();
        });
      } else {
        await tick();
      }
      inFlight.set(networkId, inFlight.get(networkId)! - 1);
      return EMPTY_ACCOUNT_STATE;
    };
    const runs: Promise<SaltScanResult>[] = [];
    jest
      .spyOn(postQuantumScan, 'startBackgroundSaltScan')
      .mockImplementation(async (target) => {
        const run = runSaltScan({
          publicKey: target.publicKey,
          canonicalSalt: target.salt,
          lookup,
          // The first scan's time box is ended by hand, with its lookups
          // still pending.
          timeoutMs: runs.length === 0 ? TIME_BOX_MS : 60_000,
        });
        runs.push(run);
        secondScan.hit();
        return run;
      });
    const timeBox = holdTimeBox();
    await twoAccounts();
    await allHeld.reached;
    expect(held).toHaveLength(8);
    timeBox.fire();
    expect((await runs[0]).status).toBe('incomplete');
    await flush();
    // Scan 1's lookups are still in flight: scan 2 waits.
    expect(runs).toHaveLength(1);
    expect([...inFlight.values()]).toEqual([4, 4]);
    hold = false;
    held.forEach((release) => release());
    await secondScan.reached;
    expect((await runs[1]).status).toBe('complete');
    expect(peak.size).toBe(2);
    for (const most of peak.values()) expect(most).toBeLessThanOrEqual(4);
  });
});
