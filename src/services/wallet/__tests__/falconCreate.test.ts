// Creating a post-quantum account: the secret slot holds exactly the 32 bytes
// of entropy, the record names the address those bytes derive, two
// derivations must agree before anything is stored, and a creation that
// cannot finish (no Falcon support, no PIN, a raced wipe) leaves nothing
// behind.
//
// SECURITY NOTE: every key here is throwaway randomness from algosdk; nothing
// real is used or logged. Storage is an in-memory Map.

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
import {
  AccountType,
  FalconAccountMetadata,
  ResetRacedError,
  Wallet,
} from '@/types/wallet';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';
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
  closeWipeWindow();
  jest.restoreAllMocks();
  falconKeys.falconSelfTestHooks.record(true);
});

describe('createFalconAccount', () => {
  it('stores exactly 32 bytes, and the record names the address they derive', async () => {
    const { account, mnemonic } = await Service.createFalconAccount({
      label: 'Post-quantum',
    });

    const key = await storedKey(account.id);
    try {
      expect(key).toHaveLength(32);
      const derived = falconKeys.deriveFalcon(key);
      expect(account).toMatchObject({
        type: AccountType.FALCON,
        address: derived.address,
        salt: derived.salt,
        scheme: 'f1',
        label: 'Post-quantum',
        backupVerified: false,
      });
      expect(account.publicKey).toBe(
        Buffer.from(algosdk.decodeAddress(derived.address).publicKey).toString(
          'hex'
        )
      );
      // The phrase is the 25-word encoding of the same 32 bytes.
      expect(mnemonic.split(' ')).toHaveLength(25);
      expect(mnemonic).toBe(algosdk.mnemonicFromSeed(key));
    } finally {
      key.fill(0);
    }

    expect(wallet()?.accounts).toEqual([
      expect.objectContaining({
        id: account.id,
        type: AccountType.FALCON,
        address: account.address,
      }),
    ]);
    expect(journal()).toEqual({});
  });

  it('stores the Falcon public key the key derives, and a metadata update never changes it', async () => {
    const { account } = await Service.createFalconAccount({ label: 'PQ' });
    const key = await storedKey(account.id);
    let expected: string;
    try {
      expected = Buffer.from(falconKeys.deriveFalcon(key).publicKey).toString(
        'hex'
      );
    } finally {
      key.fill(0);
    }
    expect(account.falconPublicKey).toBe(expected);
    const stored = () =>
      wallet()!.accounts.find(
        (a) => a.id === account.id
      ) as FalconAccountMetadata;
    expect(stored().falconPublicKey).toBe(expected);
    expect(falconKeys.storedFalconPublicKey(stored())).not.toBeNull();

    await Service.updateAccountMetadata({
      id: account.id,
      label: 'Renamed',
      falconPublicKey: '00',
    });
    expect(stored().label).toBe('Renamed');
    expect(stored().falconPublicKey).toBe(expected);
    await Service.updateAccountMetadata({
      id: account.id,
      falconPublicKey: undefined,
    });
    expect(stored().falconPublicKey).toBe(expected);
  });

  it('zeroes the generated 64-byte key', async () => {
    const generate = algosdk.generateAccount;
    const issued: Uint8Array[] = [];
    jest.spyOn(algosdk, 'generateAccount').mockImplementation(() => {
      const account = generate();
      issued.push(account.sk);
      return account;
    });

    await Service.createFalconAccount({});

    expect(issued).toHaveLength(1);
    expect(issued[0]).toHaveLength(64);
    expect(issued[0].every((b) => b === 0)).toBe(true);
  });

  it.each([
    [
      'address',
      (d: ReturnType<typeof falconKeys.deriveFalcon>) => ({
        ...d,
        address: algosdk.generateAccount().addr.toString(),
      }),
    ],
    [
      'salt',
      (d: ReturnType<typeof falconKeys.deriveFalcon>) => ({
        ...d,
        salt: (d.salt + 1) % 256,
      }),
    ],
    [
      'public key',
      (d: ReturnType<typeof falconKeys.deriveFalcon>) => {
        const publicKey = new Uint8Array(d.publicKey);
        publicKey[0] ^= 1;
        return { ...d, publicKey };
      },
    ],
  ])(
    'stores nothing when the second derivation gives a different %s',
    async (_label, alter) => {
      const real = falconKeys.deriveFalcon;
      jest
        .spyOn(falconKeys, 'deriveFalcon')
        .mockImplementationOnce((entropy) => real(entropy))
        .mockImplementationOnce((entropy) => alter(real(entropy)));

      await expect(Service.createFalconAccount({})).rejects.toThrow();
      expectNothingStored();
    }
  );

  it('refuses without post-quantum support and stores nothing', async () => {
    falconKeys.falconSelfTestHooks.record(false);
    await expect(Service.createFalconAccount({})).rejects.toThrow(
      "This device can't use post-quantum accounts."
    );
    expectNothingStored();
  });

  it('refuses on a wallet without a PIN and stores nothing', async () => {
    jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(false);
    await expect(Service.createFalconAccount({})).rejects.toThrow(
      'Set a PIN first'
    );
    expectNothingStored();
  });
});

describe('beginSaltRescan', () => {
  const stored = (id: string) =>
    wallet()!.accounts.find((a) => a.id === id) as FalconAccountMetadata;
  const blob = () => mockKv.get(WALLET_KEY);

  async function withSummary(saltScan?: FalconAccountMetadata['saltScan']) {
    const { account } = await Service.createFalconAccount({ label: 'PQ' });
    if (saltScan)
      await Service.updateAccountMetadata({ id: account.id, saltScan });
    return account.id;
  }

  it('counts the re-run on the record, keeping its last hit count and duration', async () => {
    const id = await withSummary({
      status: 'incomplete',
      hitCount: 2,
      durationMs: 50,
      rescans: 1,
    });
    await expect(Service.beginSaltRescan(id, 3)).resolves.toEqual({
      rescans: 2,
      previousHitCount: 2,
    });
    expect(stored(id).saltScan).toEqual({
      status: 'incomplete',
      hitCount: 2,
      durationMs: 50,
      rescans: 2,
    });
  });

  it('a record never scanned starts at 1, from no hits', async () => {
    const id = await withSummary();
    await expect(Service.beginSaltRescan(id, 3)).resolves.toEqual({
      rescans: 1,
      previousHitCount: 0,
    });
    expect(stored(id).saltScan).toEqual({
      status: 'incomplete',
      hitCount: 0,
      durationMs: 0,
      rescans: 1,
    });
  });

  it('a cancelled scan is counted, without its completedAt', async () => {
    const id = await withSummary({
      status: 'cancelled',
      hitCount: 1,
      durationMs: 3,
    });
    await expect(Service.beginSaltRescan(id, 3)).resolves.toEqual({
      rescans: 1,
      previousHitCount: 1,
    });
    expect(stored(id).saltScan).not.toHaveProperty('completedAt');
  });

  it.each([
    [
      'its last scan completed',
      {
        status: 'complete' as const,
        completedAt: 5,
        hitCount: 1,
        durationMs: 9,
      },
    ],
    [
      'it was re-run to the limit',
      {
        status: 'incomplete' as const,
        hitCount: 0,
        durationMs: 9,
        rescans: 3,
      },
    ],
  ])('returns null and writes nothing when %s', async (_label, saltScan) => {
    const id = await withSummary(saltScan);
    const before = blob();
    await expect(Service.beginSaltRescan(id, 3)).resolves.toBeNull();
    expect(blob()).toBe(before);
  });

  it('returns null and writes nothing for an account that is gone', async () => {
    await withSummary();
    const before = blob();
    await expect(Service.beginSaltRescan('no-such-id', 3)).resolves.toBeNull();
    expect(blob()).toBe(before);
  });

  it('returns null and writes nothing for a record that is not post-quantum', async () => {
    const id = await withSummary();
    const w = wallet()!;
    w.accounts = w.accounts.map((a) =>
      a.id === id ? ({ ...a, type: AccountType.WATCH } as never) : a
    );
    mockKv.set(WALLET_KEY, JSON.stringify(w));
    const before = blob();
    await expect(Service.beginSaltRescan(id, 3)).resolves.toBeNull();
    expect(blob()).toBe(before);
  });

  it('returns null and writes nothing without a wallet', async () => {
    await expect(Service.beginSaltRescan('any', 3)).resolves.toBeNull();
    expect(blob()).toBeUndefined();
  });
});

describe('a post-quantum creation that races a wipe', () => {
  function startWipe() {
    openWipeWindow();
    runWipeResets();
  }

  async function clearStores() {
    await AccountSecureStorage.clearAll();
    await Service.clearAllWallets();
  }

  it('is refused inside the wipe window and writes nothing', async () => {
    startWipe();
    await clearStores();
    await expect(Service.createFalconAccount({})).rejects.toBeInstanceOf(
      ResetRacedError
    );
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(secretKeys()).toEqual([]);
    expect(journal()).toEqual({});
  });

  it('is refused when the window closes while it runs, and writes nothing', async () => {
    startWipe();
    await clearStores();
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
    const created = Service.createFalconAccount({});
    await started;
    closeWipeWindow();
    release();
    await expect(created).rejects.toBeInstanceOf(ResetRacedError);
    expect(mockKv.has(WALLET_KEY)).toBe(false);
    expect(secretKeys()).toEqual([]);
    expect(journal()).toEqual({});
  });
});
