// TASK-574: when the PIN credential write throws inside the rewrap+commit
// transaction and the strict read-back cannot tell whether it landed (the read
// throws or times out), the new credential may be live. changePin then rejects
// with PinChangeOutcomeUnknownError (not the generic "Failed to change PIN"
// error) and fails the biometric convenience unlock closed: the enabled flag is
// set to false and the stored item is cleared, because it still holds the OLD
// secret. Every blob stays (TASK-573) and the vault is not rotated. A read-back
// that shows no credential or a different one is still the plain failure and
// leaves biometrics alone. setupPin keeps reporting what it reported before.
// Real AccountSecureStorage + SessionKeyVault + envelope crypto; only platform
// storage is in memory.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const secure = new Map<string, string>();
  const kv = new Map<string, string>();
  const events: { e: string }[] = [];
  const ctl = {
    credWrite: null as null | 'throw' | 'land-then-throw' | 'remove-then-throw',
    pinReadThrowsAfterCred: false,
    pinReadThrows: false,
    pinReadHangsAfterCred: false,
    pinReadHangs: false,
    biometricDeleteHangs: false,
  };
  return {
    __secure: secure,
    __kv: kv,
    __events: events,
    __ctl: ctl,
    __reset: () => {
      secure.clear();
      kv.clear();
      events.length = 0;
      ctl.credWrite = null;
      ctl.pinReadThrowsAfterCred = false;
      ctl.pinReadThrows = false;
      ctl.pinReadHangsAfterCred = false;
      ctl.pinReadHangs = false;
      ctl.biometricDeleteHangs = false;
    },
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: async (k: string) => {
        if (k === 'voi_wallet_pin') {
          if (ctl.pinReadThrows) throw new Error('keystore read failed');
          if (ctl.pinReadHangs) {
            events.push({ e: 'pinReadHung' });
            return new Promise<string | null>(() => {});
          }
        }
        return secure.has(k) ? secure.get(k)! : null;
      },
      setItem: async (k: string, v: string) => {
        if (k === 'voi_wallet_pin') {
          events.push({ e: 'cred' });
          if (ctl.pinReadThrowsAfterCred) ctl.pinReadThrows = true;
          if (ctl.pinReadHangsAfterCred) ctl.pinReadHangs = true;
          if (ctl.credWrite === 'throw') {
            throw new Error('credential write failed');
          }
          if (ctl.credWrite === 'remove-then-throw') {
            secure.delete(k);
            throw new Error('credential write failed');
          }
          if (ctl.credWrite === 'land-then-throw') {
            secure.set(k, v);
            throw new Error('credential write failed');
          }
        }
        secure.set(k, v);
      },
      deleteItem: async (k: string) => {
        if (k === 'voi_biometric_secret') {
          events.push({ e: 'clearBiometricItem' });
          if (ctl.biometricDeleteHangs) {
            return new Promise<void>(() => {});
          }
        }
        secure.delete(k);
      },
      getItemWithAuth: async (k: string) =>
        secure.has(k) ? secure.get(k)! : null,
    },
    storage: {
      getItem: async (k: string) => (kv.has(k) ? kv.get(k)! : null),
      setItem: async (k: string, v: string) => {
        if (k === 'pin_setup_pending') events.push({ e: 'mark' });
        kv.set(k, v);
      },
      removeItem: async (k: string) => {
        if (k === 'pin_setup_pending') events.push({ e: 'clear' });
        kv.delete(k);
      },
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'task574-device-idfv' },
  };
});

import algosdk from 'algosdk';
import * as platform from '@/platform';
import {
  AccountStorageError,
  PinChangeOutcomeUnknownError,
} from '@/types/wallet';
import * as ledgerChatKeyCache from '@/services/messaging/ledgerChatKeyCache';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { SessionKeyVault } from '../SessionKeyVault';
import { markPinSetupPending } from '../pinSetupPending';

const OLD_PIN = '480213';
const NEW_PIN = '935716';
const SLOT_A = 'voi_account_secret_acct-A';
const SLOT_B = 'voi_account_secret_acct-B';
const SLOTS = [SLOT_A, SLOT_B];
const BIOMETRIC_ENABLED_KEY = 'voi_biometric_enabled';
const BIOMETRIC_SECRET_KEY = 'voi_biometric_secret';

const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
  __events: { e: string }[];
  __ctl: {
    credWrite: null | 'throw' | 'land-then-throw' | 'remove-then-throw';
    pinReadThrowsAfterCred: boolean;
    pinReadThrows: boolean;
    pinReadHangsAfterCred: boolean;
    pinReadHangs: boolean;
    biometricDeleteHangs: boolean;
  };
  __reset: () => void;
};

const timeoutHost = AccountSecureStorage as unknown as {
  KEYCHAIN_READ_TIMEOUT_MS: number;
};
const ORIGINAL_READ_TIMEOUT_MS = timeoutHost.KEYCHAIN_READ_TIMEOUT_MS;

function makeAccount(id: string) {
  const kp = algosdk.generateAccount();
  const address = kp.addr.toString();
  const publicKey = Buffer.from(
    algosdk.decodeAddress(address).publicKey
  ).toString('hex');
  return {
    meta: {
      id,
      address,
      publicKey,
      type: 'standard',
      label: id,
      color: '#000000',
      isHidden: false,
      createdAt: new Date().toISOString(),
      importedAt: new Date().toISOString(),
      lastUsed: new Date().toISOString(),
      mnemonic: '',
      hasBackup: false,
      backupVerified: false,
    } as never,
    sk: kp.sk,
  };
}

type Slot = {
  version?: number;
  blobs?: { mac: string }[];
  encryptedPrivateKey?: string;
};
const slot = (key: string): Slot =>
  JSON.parse(mockPlatform.__secure.get(key) as string) as Slot;

const biometricClears = () =>
  mockPlatform.__events.filter((x) => x.e === 'clearBiometricItem');

describe('TASK-574: a PIN change whose credential outcome is unknown', () => {
  let A: ReturnType<typeof makeAccount>;
  let B: ReturnType<typeof makeAccount>;
  let warnSpy: jest.SpyInstance;

  async function expectKeysUnder(pin: string): Promise<void> {
    AccountSecureStorage.clearPrivateKeyCache();
    SessionKeyVault.clear();
    SessionKeyVault.set(pin, 'pin');
    const keyA = await AccountSecureStorage.getPrivateKey('acct-A');
    const keyB = await AccountSecureStorage.getPrivateKey('acct-B');
    expect(Buffer.from(keyA).equals(Buffer.from(A.sk))).toBe(true);
    expect(Buffer.from(keyB).equals(Buffer.from(B.sk))).toBe(true);
  }

  /** setupPin(OLD) on a clean store, then an unlocked session. */
  async function withOldPin(): Promise<void> {
    await AccountSecureStorage.setupPin(OLD_PIN, 'pin');
    SessionKeyVault.set(OLD_PIN, 'pin');
    mockPlatform.__events.length = 0;
  }

  /** Biometric unlock is on and its convenience item holds a stored secret. */
  function withBiometricUnlock(): void {
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');
    mockPlatform.__secure.set(BIOMETRIC_SECRET_KEY, 'stored-convenience-item');
  }

  async function rejection(): Promise<unknown> {
    try {
      await AccountSecureStorage.changePin(OLD_PIN, NEW_PIN, 'pin');
    } catch (error) {
      return error;
    }
    throw new Error('changePin resolved');
  }

  beforeEach(async () => {
    mockPlatform.__reset();
    SessionKeyVault.clear();
    AccountSecureStorage.clearPrivateKeyCache();
    A = makeAccount('acct-A');
    B = makeAccount('acct-B');
    for (const x of [A, B]) {
      await AccountSecureStorage.storeAccountForCreation(
        x.meta,
        x.sk,
        AccountSecureStorage.getResetGeneration()
      );
    }
    mockPlatform.__events.length = 0;
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    timeoutHost.KEYCHAIN_READ_TIMEOUT_MS = ORIGINAL_READ_TIMEOUT_MS;
    warnSpy.mockRestore();
    jest.restoreAllMocks();
  });

  it('(a) the write throws and the read-back throws: rejects with PinChangeOutcomeUnknownError, biometrics fail closed, every blob kept', async () => {
    await withOldPin();
    withBiometricUnlock();
    const oldMacs = SLOTS.map((key) => slot(key).blobs![0].mac);
    mockPlatform.__ctl.credWrite = 'land-then-throw';
    mockPlatform.__ctl.pinReadThrowsAfterCred = true;

    const error = await rejection();

    expect(error).toBeInstanceOf(PinChangeOutcomeUnknownError);
    expect(error).toBeInstanceOf(AccountStorageError);
    expect((error as Error).message).toBe('PIN change outcome unknown');
    expect((error as Error).message).not.toContain('Failed to change PIN');
    // The biometric item holds the OLD secret: the read gate is closed and the
    // item cleared.
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('false');
    expect(biometricClears()).toHaveLength(1);
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(false);
    // No account blob was dropped (TASK-573).
    SLOTS.forEach((key, i) => {
      const blobs = slot(key).blobs ?? [];
      expect(blobs).toHaveLength(2);
      expect(blobs.map((b) => b.mac)).toContain(oldMacs[i]);
    });
    // The vault is left as it was: not rotated, not cleared.
    expect(SessionKeyVault.isUnlocked()).toBe(true);
    // The credential that did land still opens every key once reads recover.
    mockPlatform.__ctl.credWrite = null;
    mockPlatform.__ctl.pinReadThrowsAfterCred = false;
    mockPlatform.__ctl.pinReadThrows = false;
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
    await expectKeysUnder(NEW_PIN);
  });

  it('(b) the write throws without landing and the read-back throws: the same error, both blobs kept, the OLD PIN still opens every key', async () => {
    await withOldPin();
    withBiometricUnlock();
    mockPlatform.__ctl.credWrite = 'throw';
    mockPlatform.__ctl.pinReadThrowsAfterCred = true;

    const error = await rejection();

    expect(error).toBeInstanceOf(PinChangeOutcomeUnknownError);
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('false');
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(false);
    for (const key of SLOTS) {
      expect(slot(key).blobs ?? []).toHaveLength(2);
    }
    mockPlatform.__ctl.credWrite = null;
    mockPlatform.__ctl.pinReadThrowsAfterCred = false;
    mockPlatform.__ctl.pinReadThrows = false;
    expect(await AccountSecureStorage.verifyPin(OLD_PIN)).toBe(true);
    await expectKeysUnder(OLD_PIN);
  });

  it('(c) a read-back that outlives the read timeout is the same unknown outcome', async () => {
    await withOldPin();
    withBiometricUnlock();
    timeoutHost.KEYCHAIN_READ_TIMEOUT_MS = 50;
    mockPlatform.__ctl.credWrite = 'land-then-throw';
    mockPlatform.__ctl.pinReadHangsAfterCred = true;

    const error = await rejection();

    expect(error).toBeInstanceOf(PinChangeOutcomeUnknownError);
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('false');
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(false);
    for (const key of SLOTS) {
      expect(slot(key).blobs ?? []).toHaveLength(2);
    }
  });

  it('(d) the unknown outcome logs only a redacted warning: no PIN, hash or salt', async () => {
    await withOldPin();
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy.mockClear();
    mockPlatform.__ctl.credWrite = 'land-then-throw';
    mockPlatform.__ctl.pinReadThrowsAfterCred = true;

    const error = await rejection();
    expect(error).toBeInstanceOf(PinChangeOutcomeUnknownError);

    const stored = JSON.parse(
      mockPlatform.__secure.get('voi_wallet_pin') as string
    ) as { hash: string; salt: string };
    const render = (arg: unknown): string => {
      if (arg instanceof Error) return `${arg.message}\n${arg.stack ?? ''}`;
      if (typeof arg === 'string') return arg;
      try {
        return JSON.stringify(arg) ?? String(arg);
      } catch {
        return String(arg);
      }
    };
    const logged = [
      ...warnSpy.mock.calls,
      ...logSpy.mock.calls,
      ...errorSpy.mock.calls,
    ]
      .flat()
      .map(render)
      .join('\n');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('outcome'),
      'credential write failed'
    );
    for (const secret of [stored.hash, stored.salt, OLD_PIN, NEW_PIN]) {
      expect(logged).not.toContain(secret);
      expect((error as Error).message).not.toContain(secret);
    }
  });

  it('(e) the write throws and the read-back shows the OLD credential: the plain failure, biometrics untouched, blobs dropped', async () => {
    await withOldPin();
    withBiometricUnlock();
    const before = SLOTS.map((key) => slot(key).blobs![0].mac);
    mockPlatform.__ctl.credWrite = 'throw';

    const error = await rejection();

    expect(error).toBeInstanceOf(AccountStorageError);
    expect(error).not.toBeInstanceOf(PinChangeOutcomeUnknownError);
    expect((error as Error).message).toBe(
      'Failed to change PIN: credential write failed'
    );
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('true');
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(true);
    expect(biometricClears()).toHaveLength(0);
    SLOTS.forEach((key, i) => {
      expect((slot(key).blobs ?? []).map((b) => b.mac)).toEqual([before[i]]);
    });
    mockPlatform.__ctl.credWrite = null;
    expect(await AccountSecureStorage.verifyPin(OLD_PIN)).toBe(true);
  });

  it('(k) an unknown outcome drops the Ledger chat key cache (the new PIN may be live)', async () => {
    const forget = jest
      .spyOn(ledgerChatKeyCache, 'forgetAllLedgerChatKeys')
      .mockResolvedValue(undefined);
    try {
      await withOldPin();
      forget.mockClear(); // setupPin clears the cache too
      mockPlatform.__ctl.credWrite = 'land-then-throw';
      mockPlatform.__ctl.pinReadThrowsAfterCred = true;
      expect(await rejection()).toBeInstanceOf(PinChangeOutcomeUnknownError);
      expect(forget).toHaveBeenCalledTimes(1);
    } finally {
      forget.mockRestore();
    }
  });

  it('(l) a plain failure keeps the Ledger chat key cache', async () => {
    const forget = jest
      .spyOn(ledgerChatKeyCache, 'forgetAllLedgerChatKeys')
      .mockResolvedValue(undefined);
    try {
      await withOldPin();
      forget.mockClear(); // setupPin clears the cache too
      mockPlatform.__ctl.credWrite = 'throw';
      const error = await rejection();
      expect(error).toBeInstanceOf(AccountStorageError);
      expect(error).not.toBeInstanceOf(PinChangeOutcomeUnknownError);
      expect(forget).not.toHaveBeenCalled();
    } finally {
      forget.mockRestore();
    }
  });

  it('(f) the write throws and the read-back finds no credential: the plain failure, biometrics untouched', async () => {
    await withOldPin();
    withBiometricUnlock();
    mockPlatform.__ctl.credWrite = 'remove-then-throw';

    const error = await rejection();

    expect(error).toBeInstanceOf(AccountStorageError);
    expect(error).not.toBeInstanceOf(PinChangeOutcomeUnknownError);
    expect((error as Error).message).toBe(
      'Failed to change PIN: credential write failed'
    );
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('true');
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(true);
    expect(biometricClears()).toHaveLength(0);
  });

  it('(g) an incorrect current PIN is the plain failure and leaves biometrics alone', async () => {
    await withOldPin();
    withBiometricUnlock();

    await expect(
      AccountSecureStorage.changePin('111111', NEW_PIN, 'pin')
    ).rejects.toThrow('Failed to change PIN: Current secret is incorrect');
    await expect(
      AccountSecureStorage.changePin('111111', NEW_PIN, 'pin')
    ).rejects.not.toBeInstanceOf(PinChangeOutcomeUnknownError);
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('true');
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(true);
  });

  it('(h) regression: the credential lands, the read-back confirms it: resolves, the NEW PIN verifies, biometrics not failed closed', async () => {
    await withOldPin();
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');
    mockPlatform.__ctl.credWrite = 'land-then-throw';

    await expect(
      AccountSecureStorage.changePin(OLD_PIN, NEW_PIN, 'pin')
    ).resolves.toBeUndefined();

    mockPlatform.__ctl.credWrite = null;
    expect(await AccountSecureStorage.verifyPin(NEW_PIN)).toBe(true);
    expect(await AccountSecureStorage.verifyPin(OLD_PIN)).toBe(false);
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('true');
    expect(biometricClears()).toHaveLength(0);
    for (const key of SLOTS) {
      expect(slot(key).blobs ?? []).toHaveLength(1);
    }
    await expectKeysUnder(NEW_PIN);
  });

  it('(i) setupPin with the same unknown outcome still rejects with its own wrapped message, not the new error', async () => {
    await markPinSetupPending();
    mockPlatform.__events.length = 0;
    mockPlatform.__ctl.credWrite = 'land-then-throw';
    mockPlatform.__ctl.pinReadThrowsAfterCred = true;

    let error: unknown;
    try {
      await AccountSecureStorage.setupPin(NEW_PIN, 'pin');
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(AccountStorageError);
    expect(error).not.toBeInstanceOf(PinChangeOutcomeUnknownError);
    expect((error as Error).message).toBe(
      'Failed to set up PIN: credential write failed'
    );
    expect(biometricClears()).toHaveLength(0);
  });

  it('(j) a biometric item delete that never settles does not hold back the unknown outcome', async () => {
    await withOldPin();
    withBiometricUnlock();
    timeoutHost.KEYCHAIN_READ_TIMEOUT_MS = 50;
    mockPlatform.__ctl.credWrite = 'land-then-throw';
    mockPlatform.__ctl.pinReadThrowsAfterCred = true;
    mockPlatform.__ctl.biometricDeleteHangs = true;

    const error = await rejection();

    expect(error).toBeInstanceOf(PinChangeOutcomeUnknownError);
    // The read gate closed before the hung delete: the stale item is inert.
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('false');
    expect(biometricClears()).toHaveLength(1);
  }, 30_000);
});
