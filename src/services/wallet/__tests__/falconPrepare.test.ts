// Preparing a phrase requires a PIN and a passed self-test, writes nothing,
// and zeroes temporary key material on both success and failure.
// Throwaway randomness only; storage is an in-memory Map.

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();
let mockHoldNextRead: { entered: () => void; release: Promise<void> } | null =
  null;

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
      getItem: jest.fn(async (k: string) => {
        const hold = mockHoldNextRead;
        if (hold) {
          mockHoldNextRead = null;
          hold.entered();
          await hold.release;
        }
        return mockKv.has(k) ? mockKv.get(k)! : null;
      }),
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
    deviceId: { getDeviceId: async () => 'falcon-create-device' },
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

import algosdk from 'algosdk';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import * as falconKeys from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { Wallet } from '@/types/wallet';
import { closeWipeWindow } from '@/services/wipe/gate';
import { MultiAccountWalletService as Service } from '../index';

const WALLET_KEY = 'voi_wallet_metadata';
const JOURNAL_KEY = 'voi_pending_account_creates';
const SECRET_PREFIX = 'voi_account_secret_';

const internals = AccountSecureStorage as unknown as {
  decryptPrivateKey(encrypted: string): Promise<Uint8Array>;
  scheduleV2UpgradeAfterStore(ids: string[]): void;
};

const secretKeys = () =>
  [...mockSecure.keys()].filter((k) => k.startsWith(SECRET_PREFIX));
const journal = (): Record<string, string> => {
  const raw = mockKv.get(JOURNAL_KEY);
  return raw ? (JSON.parse(raw) as Record<string, string>) : {};
};
const wallet = (): Wallet | null => {
  const raw = mockKv.get(WALLET_KEY);
  return raw ? (JSON.parse(raw) as Wallet) : null;
};

function expectNothingStored() {
  expect(secretKeys()).toEqual([]);
  expect(journal()).toEqual({});
  expect(wallet()?.accounts ?? []).toEqual([]);
}

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

beforeEach(() => {
  mockHoldNextRead = null;
  mockSecure.clear();
  mockKv.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(true);
  // The v2 re-wrap after a create runs in the background; it is not what
  // these tests check.
  jest
    .spyOn(internals, 'scheduleV2UpgradeAfterStore')
    .mockImplementation(() => {});
});

afterEach(() => {
  closeWipeWindow();
  jest.restoreAllMocks();
  falconKeys.falconSelfTestHooks.record(true);
});

describe('prepareFalconAccount', () => {
  it('returns only a phrase and writes nothing to secure storage, wallet storage or the journal', async () => {
    const { secureStorage, storage } = require('@/platform');
    jest.clearAllMocks();
    const result = await Service.prepareFalconAccount();
    expect(Object.keys(result)).toEqual(['mnemonic']);
    expect(result.mnemonic.split(' ')).toHaveLength(25);
    expect(secureStorage.setItem).not.toHaveBeenCalled();
    expect(secureStorage.setItemWithAuth).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expectNothingStored();
  });
  it.each([false, true])(
    'zeroes generated key and entropy even when encoding fails: %s',
    async (fails) => {
      const generate = algosdk.generateAccount;
      const encode = algosdk.mnemonicFromSeed;
      let key!: Uint8Array;
      let entropy!: Uint8Array;
      jest.spyOn(algosdk, 'generateAccount').mockImplementation(() => {
        const generated = generate();
        key = generated.sk;
        return generated;
      });
      jest.spyOn(algosdk, 'mnemonicFromSeed').mockImplementation((bytes) => {
        entropy = bytes;
        if (fails) throw new Error('encoding failed');
        return encode(bytes);
      });
      if (fails) await expect(Service.prepareFalconAccount()).rejects.toThrow();
      else await Service.prepareFalconAccount();
      expect(key.every((byte) => byte === 0)).toBe(true);
      expect(entropy).toHaveLength(32);
      expect(entropy.every((byte) => byte === 0)).toBe(true);
      expectNothingStored();
    }
  );
  it('refuses without a PIN', async () => {
    jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(false);
    await expect(Service.prepareFalconAccount()).rejects.toThrow(
      'Set a PIN first'
    );
    expectNothingStored();
  });
  it('refuses without a passed self-test', async () => {
    falconKeys.falconSelfTestHooks.record(false);
    await expect(Service.prepareFalconAccount()).rejects.toThrow(
      "This device can't use post-quantum accounts."
    );
    expectNothingStored();
  });
});

it.each([false, true])(
  'standard generation clears its key even if phrase encoding fails: %s',
  (fails) => {
    const generate = algosdk.generateAccount;
    let key!: Uint8Array;
    jest.spyOn(algosdk, 'generateAccount').mockImplementation(() => {
      const generated = generate();
      key = generated.sk;
      return generated;
    });
    if (fails)
      jest.spyOn(algosdk, 'secretKeyToMnemonic').mockImplementation(() => {
        throw new Error('encoding failed');
      });
    if (fails) expect(() => Service.generateWallet()).toThrow();
    else Service.generateWallet();
    expect(key.every((byte) => byte === 0)).toBe(true);
    expectNothingStored();
  }
);
