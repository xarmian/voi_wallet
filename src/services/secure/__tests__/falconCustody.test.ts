// A post-quantum account holds its own key: it counts as key-bearing (so a
// Falcon-only wallet keeps its PIN), it is protected from a keyless list
// delete, its backup can be verified, and the boot reconcile owns its secret
// without ever treating it as a phantom standard record.
//
// SECURITY NOTE: throwaway keys only; storage is an in-memory Map.

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();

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
      getItem: jest.fn(async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        mockSecure.set(k, v);
      }),
      deleteItem: jest.fn(async (k: string) => {
        mockSecure.delete(k);
      }),
      getItemWithAuth: jest.fn(async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null
      ),
      setItemWithAuth: jest.fn(async (k: string, v: string) => {
        mockSecure.set(k, v);
      }),
    },
    storage: {
      getItem: jest.fn(async (k: string) =>
        mockKv.has(k) ? mockKv.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        mockKv.set(k, v);
      }),
      removeItem: jest.fn(async (k: string) => {
        mockKv.delete(k);
      }),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach((k) => mockKv.delete(k));
      }),
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'falcon-custody-device' },
  };
});
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/notifications/subscribePass', () => ({
  invalidateAccountSubscribePasses: jest.fn(),
}));
// The orphan-PIN path loads the wallet store, which loads AsyncStorage.
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiGet: jest.fn(async () => []),
    multiSet: jest.fn(async () => {}),
    multiRemove: jest.fn(async () => {}),
  },
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { runFalconSelfTest } from '../falcon/selfTest';
import { deriveFalcon } from '../falcon/falconKeys';
import { clearOrphanPin, ORPHAN_PIN_UNVERIFIABLE_MESSAGE } from '../orphanPin';
import { MultiAccountWalletService as Service } from '@/services/wallet';
import { isListDeletionProtected } from '@/services/wallet/listDeletionProtection';
import {
  AccountType,
  accountTypeHoldsOwnKey,
  classifyKeyHolding,
  isBackupVerified,
  needsBackupVerification,
} from '@/types/wallet';
import type { AccountMetadata, Wallet } from '@/types/wallet';

const WALLET_KEY = 'voi_wallet_metadata';

const internals = AccountSecureStorage as unknown as {
  scheduleV2UpgradeAfterStore(ids: string[]): void;
  walletKeyUsableLocked(
    owner: { id: string; type: AccountType },
    address: string
  ): Promise<boolean | undefined>;
};

function falconRecord(
  extra: Record<string, unknown> = {}
): AccountMetadata & { entropy: Uint8Array } {
  const entropy = algosdk.generateAccount().sk.slice(0, 32);
  const d = deriveFalcon(entropy);
  return {
    id: `falcon-${d.address.slice(0, 6)}`,
    address: d.address,
    publicKey: Buffer.from(algosdk.decodeAddress(d.address).publicKey).toString(
      'hex'
    ),
    type: AccountType.FALCON,
    scheme: 'f1',
    salt: d.salt,
    label: 'PQ',
    color: '#000000',
    isHidden: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    lastUsed: '2026-12-01T00:00:00.000Z',
    backupVerified: false,
    ...extra,
    entropy,
  } as unknown as AccountMetadata & { entropy: Uint8Array };
}

function writeWallet(accounts: AccountMetadata[]) {
  const wallet: Wallet = {
    id: 'wallet-1',
    version: '1.0',
    createdAt: '2026-12-01T00:00:00.000Z',
    accounts: accounts.map((a) => {
      const { entropy: _entropy, ...rest } = a as AccountMetadata & {
        entropy?: Uint8Array;
      };
      return rest as AccountMetadata;
    }),
    activeAccountId: accounts[0]?.id ?? '',
    settings: {
      theme: 'system',
      currency: 'USD',
      hideSmallBalances: false,
      requireBiometric: false,
      autoLock: 5,
      notifications: {
        transactionAlerts: true,
        priceAlerts: false,
        securityAlerts: true,
        pushNotifications: true,
      },
    },
  };
  mockKv.set(WALLET_KEY, JSON.stringify(wallet));
}

const storedWallet = (): Wallet => JSON.parse(mockKv.get(WALLET_KEY)!);

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

beforeEach(() => {
  mockSecure.clear();
  mockKv.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .spyOn(internals, 'scheduleV2UpgradeAfterStore')
    .mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the custody model for a post-quantum account', () => {
  const pq = { type: AccountType.FALCON } as const;

  it('classifies it as holding its key', () => {
    expect(classifyKeyHolding(pq)).toBe('present');
    expect(classifyKeyHolding(pq, 'absent')).toBe('present');
  });

  it('accountTypeHoldsOwnKey admits a post-quantum account', () => {
    expect(accountTypeHoldsOwnKey(AccountType.FALCON)).toBe(true);
  });

  it('isBackupVerified needs a literal true on a post-quantum account', () => {
    expect(isBackupVerified({ ...pq, backupVerified: true })).toBe(true);
    expect(isBackupVerified({ ...pq, backupVerified: false })).toBe(false);
    expect(isBackupVerified(pq)).toBe(false);
  });

  it('an unverified post-quantum account needs its backup verified', () => {
    expect(needsBackupVerification({ ...pq, backupVerified: false })).toBe(
      true
    );
    expect(needsBackupVerification({ ...pq, backupVerified: true })).toBe(
      false
    );
  });

  it('list deletion protects a post-quantum account without a slot read', async () => {
    const probe = jest.spyOn(AccountSecureStorage, 'probeSecretPresenceStrict');
    await expect(isListDeletionProtected(falconRecord())).resolves.toBe(true);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('a Falcon-only wallet', () => {
  it('is key-bearing', async () => {
    writeWallet([falconRecord()]);
    await expect(Service.hasKeyBearingAccountStrict()).resolves.toBe(true);
  });

  it('keeps its PIN: the orphan-PIN clear refuses', async () => {
    writeWallet([falconRecord()]);
    await expect(clearOrphanPin()).rejects.toThrow(
      ORPHAN_PIN_UNVERIFIABLE_MESSAGE
    );
  });

  it('the boot reconcile owns a post-quantum secret and never prunes it', async () => {
    const f = falconRecord();
    writeWallet([f]);
    await expect(Service.getBlobAccountIdsStrict()).resolves.toEqual({
      standardIds: [],
      allIds: [f.id],
      standardAccounts: [],
    });
    await expect(Service.getStandardAccountIdsStrict()).resolves.toEqual([]);
  });
});

describe('backup verification of a post-quantum account', () => {
  it('markBackupVerified accepts a post-quantum account', async () => {
    const f = falconRecord();
    writeWallet([f]);
    const result = await Service.markBackupVerified(f.id, f.address);
    expect(result).toMatchObject({
      id: f.id,
      type: AccountType.FALCON,
      backupVerified: true,
    });
    expect(storedWallet().accounts[0]).toMatchObject({
      id: f.id,
      backupVerified: true,
    });
  });

  it('a post-quantum record without backupVerified reads false', async () => {
    const f = falconRecord();
    delete (f as { backupVerified?: boolean }).backupVerified;
    writeWallet([f]);
    const wallet = await Service.getCurrentWallet();
    expect(wallet?.accounts[0]).toMatchObject({
      type: AccountType.FALCON,
      backupVerified: false,
    });
  });
});

describe('the found-keys owner check', () => {
  it("reads a post-quantum owner's slot as a post-quantum key", async () => {
    const f = falconRecord();
    const token = await AccountSecureStorage.storeAccountForCreation(
      f,
      Uint8Array.from(f.entropy),
      AccountSecureStorage.getResetGeneration()
    );
    await AccountSecureStorage.commitPendingCreate(f.id, token, {
      upgrade: false,
    });
    await expect(
      internals.walletKeyUsableLocked(
        { id: f.id, type: AccountType.FALCON },
        f.address
      )
    ).resolves.toBe(true);
  });
});
