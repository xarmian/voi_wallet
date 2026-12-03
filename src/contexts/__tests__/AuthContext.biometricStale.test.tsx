// Lock-screen biometric unlock with a stale biometric-convenience item: the item
// holds a secret the stored PIN credential no longer verifies (a PIN change
// whose biometric refresh never landed). unlockWithBiometrics must refuse,
// turn biometrics off in storage and in authState, and leave the session locked.
//
// Real AuthProvider, biometric unlock, AccountSecureStorage and SessionKeyVault;
// the platform is in memory and the wallet presence probes are stubbed so boot
// lands on the locked lock screen.
//
// SECURITY NOTE: the PINs below are throwaway test strings; no key material is
// used.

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
    isMobile: () => true,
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
      getItemWithAuth: jest.fn(async (k: string) =>
        secure.has(k) ? secure.get(k)! : null
      ),
      setItemWithAuth: async (k: string, v: string) => {
        secure.set(k, v);
      },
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
      isAvailable: async () => true,
      isEnrolled: async () => true,
    },
    deviceId: { getDeviceId: async () => 'bio-stale-device-idfv' },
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
    getAllKeys: jest.fn(async () => []),
  },
}));
// A wallet with a key-bearing account exists, so boot requires the PIN.
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    hasWalletWithAccountsStrict: jest.fn(async () => true),
    hasKeyBearingAccountStrict: jest.fn(async () => true),
  },
}));
jest.mock('@/services/wallet/crossStoreReconcile', () => ({
  reconcileCrossStoreHalfState: jest.fn(async () => ({
    ran: true,
    orphanSecretsDeleted: [],
    phantomAccountsPruned: [],
    staleJournalDropped: [],
  })),
}));
jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));
// Inert collaborators of the provider.
jest.mock('@/services/wipe', () => ({
  wipeAllLocalData: jest.fn(async () => {}),
  isWipeInFlight: jest.fn(() => false),
}));
jest.mock('@/services/wipe/notices', () => ({
  showWipeCompleteNotice: jest.fn(),
}));
jest.mock('@/services/secure/sessionTeardown', () => ({
  enterLockedState: jest.fn(),
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: {
    setUnlocked: jest.fn(),
    isUnlocked: jest.fn(() => false),
    subscribe: jest.fn(() => () => {}),
  },
}));
jest.mock('@/utils/security', () => ({
  SecurityUtils: { generateSessionId: jest.fn(() => 'test-session-id') },
}));
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: {
    getInstance: jest.fn(() => ({ setUnlockState: jest.fn() })),
  },
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
}));

import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import * as platform from '@/platform';
import { AuthProvider, useAuth } from '../AuthContext';
import type { AuthContextType } from '../AuthContext';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AppLockSignal } from '@/services/secure/appLockState';

jest.setTimeout(120000);

const CURRENT_PIN = '482917';
const STALE_PIN = '730561';
const ITEM = 'voi_biometric_secret';
const FLAG = 'voi_biometric_enabled';

const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
  __reset: () => void;
};

let mounted: { unmount: () => void } | null = null;

beforeEach(async () => {
  mockPlatform.__reset();
  SessionKeyVault.clear();
  await AccountSecureStorage.setupPin(CURRENT_PIN, 'pin');
  await AccountSecureStorage.setBiometricEnabled(true);
});

afterEach(() => {
  mounted?.unmount();
  mounted = null;
  SessionKeyVault.clear();
});

async function bootAuth(): Promise<{ current: AuthContextType }> {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <AuthProvider>{children}</AuthProvider>
  );
  const rendered = await renderHook(() => useAuth(), { wrapper });
  await waitFor(
    () => expect(rendered.result.current.authState.authChecked).toBe(true),
    { timeout: 60000 }
  );
  mounted = rendered;
  return rendered.result;
}

describe('AuthContext.unlockWithBiometrics — stale biometric item', () => {
  it('refuses, turns biometrics off and stays locked', async () => {
    mockPlatform.__secure.set(
      ITEM,
      JSON.stringify({ secret: STALE_PIN, secretSource: 'pin' })
    );
    const result = await bootAuth();
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.biometricEnabled).toBe(true);

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.unlockWithBiometrics();
    });

    expect(ok).toBe(false);
    expect(result.current.authState.biometricEnabled).toBe(false);
    expect(result.current.authState.isLocked).toBe(true);
    expect(result.current.authState.isAuthenticated).toBe(false);
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(AppLockSignal.setUnlocked).not.toHaveBeenCalledWith(true);
    expect(mockPlatform.__kv.get(FLAG)).toBe('false');
    expect(mockPlatform.__secure.has(ITEM)).toBe(false);
  });

  it('a current item still unlocks', async () => {
    mockPlatform.__secure.set(
      ITEM,
      JSON.stringify({ secret: CURRENT_PIN, secretSource: 'pin' })
    );
    const result = await bootAuth();
    expect(result.current.authState.isLocked).toBe(true);

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.unlockWithBiometrics();
    });

    expect(ok).toBe(true);
    expect(result.current.authState.isLocked).toBe(false);
    expect(result.current.authState.biometricEnabled).toBe(true);
    expect(SessionKeyVault.getSecret()).toBe(CURRENT_PIN);
  });
});
