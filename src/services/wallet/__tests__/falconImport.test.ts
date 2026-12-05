// Importing a post-quantum account from its 25-word phrase: the slot holds
// exactly the 32 bytes the phrase encodes, the record names the address
// deriveFalcon gives for them, the buffers the import allocates are zeroed,
// and an account already in the wallet is refused (only when every address
// an import would add is already there).
//
// SECURITY NOTE: the phrases are public fixture vectors and throwaway algosdk
// keys; nothing real is used or logged. Storage is an in-memory Map.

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
    deviceId: { getDeviceId: async () => 'falcon-import-device' },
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
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import * as falconKeys from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import {
  AccountExistsError,
  AccountType,
  InvalidMnemonicError,
  ResetRacedError,
  Wallet,
} from '@/types/wallet';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
import { MultiAccountWalletService as Service } from '../index';
import {
  entropyOf,
  kat,
} from '@/services/secure/falcon/__tests__/falconFixtures';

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

async function storedKey(id: string): Promise<Uint8Array> {
  const payload = JSON.parse(mockSecure.get(`${SECRET_PREFIX}${id}`)!) as {
    encryptedPrivateKey: string;
  };
  return internals.decryptPrivateKey(payload.encryptedPrivateKey);
}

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
  SessionKeyVault.clear();
  closeWipeWindow();
  jest.restoreAllMocks();
  falconKeys.falconSelfTestHooks.record(true);
});

const v = kat.vectors.find((x) => x.id === 2)!;
const ENTROPY = entropyOf(v);
const MNEMONIC = algosdk.mnemonicFromSeed(ENTROPY);

describe('importFalconAccountFromMnemonic', () => {
  it("stores exactly the phrase's 32 bytes, under the address deriveFalcon gives", async () => {
    const { account, publicKey } =
      await Service.importFalconAccountFromMnemonic({
        mnemonic: `  ${MNEMONIC.toUpperCase()} `,
        label: 'Restored PQ',
      });

    const key = await storedKey(account.id);
    try {
      expect([...key]).toEqual([...ENTROPY]);
      const derived = falconKeys.deriveFalcon(key);
      expect(derived.address).toBe(v.falconAddress);
      expect(account).toMatchObject({
        type: AccountType.FALCON,
        address: derived.address,
        salt: derived.salt,
        scheme: 'f1',
        label: 'Restored PQ',
        backupVerified: false,
      });
      expect(account.publicKey).toBe(
        Buffer.from(algosdk.decodeAddress(derived.address).publicKey).toString(
          'hex'
        )
      );
      expect(account.importedAt).toEqual(expect.any(String));
      expect(Buffer.from(publicKey).toString('hex')).toBe(v.falconPublicKey);
      // The record keeps the derived Falcon public key.
      expect(account.falconPublicKey).toBe(v.falconPublicKey);
    } finally {
      key.fill(0);
    }
    expect(wallet()?.accounts).toEqual([
      expect.objectContaining({
        id: account.id,
        address: v.falconAddress,
        falconPublicKey: v.falconPublicKey,
      }),
    ]);
    expect(journal()).toEqual({});
  });

  it('counts the phrase as backed up only on a literal true', async () => {
    const { account } = await Service.importFalconAccountFromMnemonic({
      mnemonic: MNEMONIC,
      backupVerified: true,
    });
    expect(account.backupVerified).toBe(true);
    expect(account.label).toMatch(/^Post-quantum Account \d+$/);
  });

  it('zeroes the entropy it decodes from the phrase', async () => {
    const issued: Uint8Array[] = [];
    const real = algosdk.seedFromMnemonic;
    jest.spyOn(algosdk, 'seedFromMnemonic').mockImplementation((m) => {
      const seed = real(m);
      issued.push(seed);
      return seed;
    });
    await Service.importFalconAccountFromMnemonic({ mnemonic: MNEMONIC });
    expect(issued).toHaveLength(1);
    expect(issued[0]).toHaveLength(32);
    expect(issued[0].every((b) => b === 0)).toBe(true);
  });

  it('zeroes the entropy when the import is refused', async () => {
    // Unlocked, as the app is while it imports: the duplicate's key slot is
    // checked, and with a PIN set that needs the vault.
    SessionKeyVault.set('123456', 'pin');
    await Service.importFalconAccountFromMnemonic({ mnemonic: MNEMONIC });
    const issued: Uint8Array[] = [];
    const real = algosdk.seedFromMnemonic;
    jest.spyOn(algosdk, 'seedFromMnemonic').mockImplementation((m) => {
      const seed = real(m);
      issued.push(seed);
      return seed;
    });
    await expect(
      Service.importFalconAccountFromMnemonic({ mnemonic: MNEMONIC })
    ).rejects.toBeInstanceOf(AccountExistsError);
    expect(issued[0].every((b) => b === 0)).toBe(true);
  });

  it('refuses the account when it is already in the wallet', async () => {
    // Unlocked, as in the test above.
    SessionKeyVault.set('123456', 'pin');
    await Service.importFalconAccountFromMnemonic({ mnemonic: MNEMONIC });
    const before = secretKeys();
    await expect(
      Service.importFalconAccountFromMnemonic({ mnemonic: MNEMONIC })
    ).rejects.toThrow('Account already exists in wallet');
    expect(secretKeys()).toEqual(before);
    expect(wallet()?.accounts).toHaveLength(1);
  });

  it('refuses an invalid phrase and stores nothing', async () => {
    const words = MNEMONIC.split(' ');
    words[24] = words[24] === 'abandon' ? 'ability' : 'abandon';
    await expect(
      Service.importFalconAccountFromMnemonic({ mnemonic: words.join(' ') })
    ).rejects.toBeInstanceOf(InvalidMnemonicError);
    expectNothingStored();
  });

  it('refuses without post-quantum support or without a PIN, storing nothing', async () => {
    falconKeys.falconSelfTestHooks.record(false);
    await expect(
      Service.importFalconAccountFromMnemonic({ mnemonic: MNEMONIC })
    ).rejects.toThrow("This device can't use post-quantum accounts.");
    expectNothingStored();
    falconKeys.falconSelfTestHooks.record(true);
    jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(false);
    await expect(
      Service.importFalconAccountFromMnemonic({ mnemonic: MNEMONIC })
    ).rejects.toThrow('Set a PIN first');
    expectNothingStored();
  });

  it('is refused when a wipe runs while it imports, and writes nothing', async () => {
    openWipeWindow();
    runWipeResets();
    await AccountSecureStorage.clearAll();
    await Service.clearAllWallets();
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    mockHoldNextRead = {
      entered,
      release: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    const imported = Service.importFalconAccountFromMnemonic({
      mnemonic: MNEMONIC,
    });
    await started;
    closeWipeWindow();
    release();
    await expect(imported).rejects.toBeInstanceOf(ResetRacedError);
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(secretKeys()).toEqual([]);
    expect(journal()).toEqual({});
  });
});

describe('importableAddressesStrict', () => {
  it('returns the addresses not yet in the wallet, and refuses when there are none', async () => {
    await Service.importFalconAccountFromMnemonic({ mnemonic: MNEMONIC });
    const a = v.ed25519Address;
    const f = v.falconAddress;
    await expect(Service.importableAddressesStrict([a, f])).resolves.toEqual([
      a,
    ]);
    await expect(Service.importableAddressesStrict([f])).rejects.toBeInstanceOf(
      AccountExistsError
    );
    await expect(Service.importableAddressesStrict([a])).resolves.toEqual([a]);
  });

  it('fails closed when the wallet cannot be read', async () => {
    jest
      .spyOn(Service, 'readWalletStrict')
      .mockRejectedValueOnce(new Error('read failed'));
    await expect(
      Service.importableAddressesStrict([v.falconAddress])
    ).rejects.toThrow('read failed');
  });
});
