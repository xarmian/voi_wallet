// Unit tests for the biometric-unlock orchestration (DOC-137 §3.3/§3.4, PR6) —
// THE fix that makes a biometric-unlocked session hold the vault secret:
//   - success: reads the convenience item, checks it against the stored PIN
//     credential, and populates the SessionKeyVault;
//   - stale item (holds a secret the current credential does not verify):
//     turns biometrics off, deletes the item, does NOT populate the vault;
//   - undeterminable check (the credential read fails): cancelled, nothing
//     changed, vault NOT populated;
//   - invalidation (getItemWithAuth resolves null): clears BIOMETRIC_ENABLED_KEY,
//     does NOT populate the vault, and does NOT throw (never routes to mnemonic);
//   - cancel (getItemWithAuth throws): keeps biometrics enabled, does NOT
//     populate the vault, and does NOT throw.
//
// Real AccountSecureStorage over an in-memory platform with per-key fault
// injection.
//
// SECURITY NOTE: throwaway strings stand in for the user secret; none is logged.

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const secure = new Map<string, string>();
  const kv = new Map<string, string>();
  // Per-key fault injection: a key in a set makes that operation throw.
  const faults = {
    secureRead: new Set<string>(),
    secureSet: new Set<string>(),
    secureDelete: new Set<string>(),
    authSet: new Set<string>(),
    kvSet: new Set<string>(),
  };
  return {
    __secure: secure,
    __kv: kv,
    __faults: faults,
    __reset: () => {
      secure.clear();
      kv.clear();
      Object.values(faults).forEach((set) => set.clear());
    },
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: jest.fn(async (k: string) => {
        if (faults.secureRead.has(k)) throw new Error('read failed');
        return secure.has(k) ? secure.get(k)! : null;
      }),
      setItem: jest.fn(async (k: string, v: string) => {
        if (faults.secureSet.has(k)) throw new Error('write failed');
        secure.set(k, v);
      }),
      deleteItem: jest.fn(async (k: string) => {
        if (faults.secureDelete.has(k)) throw new Error('delete failed');
        secure.delete(k);
      }),
      getItemWithAuth: jest.fn(async (k: string) =>
        secure.has(k) ? secure.get(k)! : null
      ),
      setItemWithAuth: jest.fn(async (k: string, v: string) => {
        if (faults.authSet.has(k)) throw new Error('auth write failed');
        secure.set(k, v);
      }),
    },
    storage: {
      getItem: jest.fn(async (k: string) => (kv.has(k) ? kv.get(k)! : null)),
      setItem: jest.fn(async (k: string, v: string) => {
        if (faults.kvSet.has(k)) throw new Error('write failed');
        kv.set(k, v);
      }),
      removeItem: jest.fn(async (k: string) => {
        kv.delete(k);
      }),
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: {
      getDeviceId: async () => 'bio-unlock-test-device-idfv',
    },
  };
});

import * as platform from '@/platform';
import { unlockVaultWithBiometrics } from '../biometricUnlock';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { SessionKeyVault } from '../SessionKeyVault';

jest.setTimeout(60000);

const BIOMETRIC_SECRET_KEY = 'voi_biometric_secret';
const BIOMETRIC_ENABLED_KEY = 'voi_biometric_enabled';
const PIN_KEY = 'voi_wallet_pin';
const THROTTLE_KEY = 'voi_pin_throttle';

const PIN = '123456';
const OTHER_PIN = '654321';
const PASSPHRASE = 'a-long-passphrase';

type Faults = {
  secureRead: Set<string>;
  secureSet: Set<string>;
  secureDelete: Set<string>;
  authSet: Set<string>;
  kvSet: Set<string>;
};

const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
  __faults: Faults;
  __reset: () => void;
  secureStorage: { getItemWithAuth: jest.Mock };
};

// Stored PIN credentials, built once (PBKDF2) and restored per test.
let pinCredential: Map<string, string>;
let passphraseCredential: Map<string, string>;

async function buildCredential(
  secret: string,
  source: 'pin' | 'passphrase'
): Promise<Map<string, string>> {
  mockPlatform.__reset();
  await AccountSecureStorage.setupPin(secret, source);
  const snapshot = new Map(mockPlatform.__secure);
  mockPlatform.__reset();
  return snapshot;
}

function restoreCredential(snapshot: Map<string, string>) {
  snapshot.forEach((v, k) => mockPlatform.__secure.set(k, v));
}

function seedItem(secret: string, secretSource: 'pin' | 'passphrase') {
  mockPlatform.__secure.set(
    BIOMETRIC_SECRET_KEY,
    JSON.stringify({ secret, secretSource })
  );
}

function resetThrottleMirror() {
  (
    AccountSecureStorage as unknown as { throttleMirror: unknown }
  ).throttleMirror = null;
}

beforeAll(async () => {
  pinCredential = await buildCredential(PIN, 'pin');
  passphraseCredential = await buildCredential(PASSPHRASE, 'passphrase');
});

beforeEach(() => {
  mockPlatform.__reset();
  resetThrottleMirror();
  SessionKeyVault.clear();
  mockPlatform.secureStorage.getItemWithAuth.mockClear();
});

afterEach(() => {
  SessionKeyVault.clear();
  jest.restoreAllMocks();
});

describe('unlockVaultWithBiometrics — success populates the vault', () => {
  it('reads the convenience secret and sets the vault secret + source', async () => {
    restoreCredential(pinCredential);
    seedItem(PIN, 'pin');
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');

    expect(SessionKeyVault.isUnlocked()).toBe(false);
    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    expect(outcome).toEqual({ status: 'unlocked' });
    expect(SessionKeyVault.isUnlocked()).toBe(true);
    expect(SessionKeyVault.getSecret()).toBe(PIN);
    expect(SessionKeyVault.getSecretSource()).toBe('pin');
    // Biometrics stays enabled on success.
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('true');
  });

  it('preserves a passphrase secretSource into the vault', async () => {
    restoreCredential(passphraseCredential);
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');
    seedItem(PASSPHRASE, 'passphrase');
    const outcome = await unlockVaultWithBiometrics('Unlock');
    expect(outcome.status).toBe('unlocked');
    expect(SessionKeyVault.getSecretSource()).toBe('passphrase');
  });
});

describe('unlockVaultWithBiometrics — gates on the PERSISTED enabled-flag (Codex P1)', () => {
  it('when the persisted flag is false, does NOT read the convenience item and routes to PIN', async () => {
    // A stale item is present, but the persisted flag is false (e.g. a changePin
    // fail-safe disabled biometrics without updating in-memory React state).
    seedItem('111111', 'pin');
    // Flag absent/false.
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBeUndefined();

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    // Routed to PIN (invalidated) WITHOUT reading the stale item.
    expect(outcome).toEqual({ status: 'invalidated' });
    expect(mockPlatform.secureStorage.getItemWithAuth).not.toHaveBeenCalled();
    // The vault was NOT populated with the stale secret.
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(SessionKeyVault.getSecret()).toBeNull();
  });
});

describe('unlockVaultWithBiometrics — invalidation (null) clears the flag, never mnemonic', () => {
  it('when the item is invalidated/absent: clears BIOMETRIC_ENABLED_KEY, no vault, no throw', async () => {
    // Item absent => getItemWithAuth resolves null (enrollment change / absent).
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    // Falls back to PIN — NEVER the mnemonic. The invariant surfaces as: no throw.
    expect(outcome).toEqual({ status: 'invalidated' });
    // The stale enabled flag was cleared.
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('false');
    // The vault was NOT populated.
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(SessionKeyVault.getSecret()).toBeNull();
  });
});

describe('unlockVaultWithBiometrics — cancel (throw) keeps biometrics enabled', () => {
  it('when getItemWithAuth throws (user cancelled / auth failed): cancelled, flag kept, no vault, no throw', async () => {
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');
    mockPlatform.secureStorage.getItemWithAuth.mockImplementationOnce(
      async () => {
        throw new Error('User canceled the authentication');
      }
    );

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    expect(outcome).toEqual({ status: 'cancelled' });
    // Biometrics stays enabled on a cancel (the user can retry).
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('true');
    // The vault was NOT populated, and no error propagated to the mnemonic path.
    expect(SessionKeyVault.isUnlocked()).toBe(false);
  });
});

describe('unlockVaultWithBiometrics — the secret is checked against the current credential', () => {
  it('a stale secret: invalidated, vault empty, flag off, item deleted', async () => {
    restoreCredential(pinCredential);
    seedItem(OTHER_PIN, 'pin');
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    expect(outcome).toEqual({ status: 'invalidated' });
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(SessionKeyVault.getSecret()).toBeNull();
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('false');
    expect(await AccountSecureStorage.isBiometricEnabled()).toBe(false);
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(false);
  });

  it('a current secret: unlocked, the vault holds it, nothing cleared', async () => {
    restoreCredential(pinCredential);
    seedItem(PIN, 'pin');
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    expect(outcome).toEqual({ status: 'unlocked' });
    expect(SessionKeyVault.getSecret()).toBe(PIN);
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('true');
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(true);
  });

  it('the credential read throws: cancelled, vault empty, flag and item kept', async () => {
    restoreCredential(pinCredential);
    seedItem(PIN, 'pin');
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');
    mockPlatform.__faults.secureRead.add(PIN_KEY);

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(SessionKeyVault.getSecret()).toBeNull();
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('true');
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(true);
  });

  it('no credential stored: invalidated, vault empty, flag off', async () => {
    seedItem(PIN, 'pin');
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');
    expect(mockPlatform.__secure.has(PIN_KEY)).toBe(false);

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    expect(outcome).toEqual({ status: 'invalidated' });
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(mockPlatform.__kv.get(BIOMETRIC_ENABLED_KEY)).toBe('false');
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(false);
  });

  it('the check does not read, count or write the PIN throttle', async () => {
    restoreCredential(pinCredential);
    seedItem(OTHER_PIN, 'pin');
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    expect(outcome).toEqual({ status: 'invalidated' });
    expect(mockPlatform.__secure.has(THROTTLE_KEY)).toBe(false);
    expect(mockPlatform.__kv.has(THROTTLE_KEY)).toBe(false);
    const state = await AccountSecureStorage.getPinThrottleState();
    expect(state).toEqual({ lockedUntil: null, attemptsRemaining: 5 });
  });

  it('never logs the secret on the stale or unknown paths', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (method) => jest.spyOn(console, method).mockImplementation(() => {})
    );

    restoreCredential(pinCredential);
    seedItem(OTHER_PIN, 'pin');
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');
    expect((await unlockVaultWithBiometrics('Unlock')).status).toBe(
      'invalidated'
    );

    seedItem(PIN, 'pin');
    mockPlatform.__kv.set(BIOMETRIC_ENABLED_KEY, 'true');
    mockPlatform.__faults.secureRead.add(PIN_KEY);
    expect((await unlockVaultWithBiometrics('Unlock')).status).toBe(
      'cancelled'
    );

    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        for (const arg of call) {
          const text =
            typeof arg === 'string'
              ? arg
              : (JSON.stringify(arg) ?? String(arg));
          expect(text).not.toContain(OTHER_PIN);
          expect(text).not.toContain(PIN);
        }
      }
    }
  });
});

describe('unlockVaultWithBiometrics — a PIN change whose biometric refresh never landed', () => {
  it('credential new, item old, flag on: invalidated, vault empty, flag off; the new PIN verifies', async () => {
    await AccountSecureStorage.setupPin('111111', 'pin');
    seedItem('111111', 'pin');
    await AccountSecureStorage.setBiometricEnabled(true);

    // The refresh write fails, and the fail-safe that follows lands nothing:
    // the flag writes and the item delete all fail. This leaves the state a
    // process death between the credential commit and the refresh leaves.
    mockPlatform.__faults.authSet.add(BIOMETRIC_SECRET_KEY);
    mockPlatform.__faults.kvSet.add(BIOMETRIC_ENABLED_KEY);
    mockPlatform.__faults.secureSet.add(BIOMETRIC_ENABLED_KEY);
    mockPlatform.__faults.secureDelete.add(BIOMETRIC_SECRET_KEY);

    await AccountSecureStorage.changePin('111111', '222222', 'pin');

    mockPlatform.__faults.authSet.clear();
    mockPlatform.__faults.kvSet.clear();
    mockPlatform.__faults.secureSet.clear();
    mockPlatform.__faults.secureDelete.clear();
    SessionKeyVault.clear();

    // Credential new, item old, flag on.
    expect(
      JSON.parse(mockPlatform.__secure.get(BIOMETRIC_SECRET_KEY)!).secret
    ).toBe('111111');
    expect(await AccountSecureStorage.isBiometricEnabled()).toBe(true);

    const outcome = await unlockVaultWithBiometrics('Unlock your wallet');

    expect(outcome).toEqual({ status: 'invalidated' });
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(SessionKeyVault.getSecret()).toBeNull();
    expect(await AccountSecureStorage.isBiometricEnabled()).toBe(false);
    expect(mockPlatform.__secure.has(BIOMETRIC_SECRET_KEY)).toBe(false);
    expect(await AccountSecureStorage.verifyPin('222222')).toBe(true);
  });
});
