/**
 * The PIN removals and the provider, joined: the real storage calls (the
 * restore's, PIN setup's and the orphan PIN cleanup's) run under a mounted
 * provider. Only the
 * platform is in memory; the wipe, deep links and biometrics are inert.
 * SECURITY NOTE: fixture PIN and throwaway accounts only.
 */
jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  const secure = new Map<string, string>();
  const kv = new Map<string, string>();
  const store = (map: Map<string, string>) => ({
    getItem: async (k: string) => map.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      map.set(k, v);
    },
  });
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
      ...store(secure),
      deleteItem: async (k: string) => {
        secure.delete(k);
      },
      getItemWithAuth: async (k: string) => secure.get(k) ?? null,
    },
    storage: {
      ...store(kv),
      removeItem: async (k: string) => {
        kv.delete(k);
      },
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'fixture-device-idfv' },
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
jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));
jest.mock('@/services/wipe', () => ({ isWipeInFlight: () => false }));
jest.mock('@/services/wipe/notices', () => ({}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/utils/security', () => ({
  SecurityUtils: { generateSessionId: () => 'test-session-id' },
}));
jest.mock('@/services/deeplink', () => ({
  DeepLinkService: { getInstance: () => ({ setUnlockState: jest.fn() }) },
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: async () => false,
  isEnrolledAsync: async () => false,
}));

import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import algosdk from 'algosdk';
import * as platform from '@/platform';
import { AuthProvider, useAuth } from '../AuthContext';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  clearOrphanPin,
  removePinKeptForFoundAccounts,
} from '@/services/secure/orphanPin';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { removeOldPinForRestore } from '@/services/backup/restorers';
import type { BackupAccountData } from '@/services/backup/types';
import { AccountType } from '@/types/wallet';

jest.setTimeout(60000);

const FIXTURE_PIN = '123456';
const mockPlatform = platform as unknown as {
  __secure: Map<string, string>;
  __kv: Map<string, string>;
};

function backupFile(): BackupAccountData[] {
  const kp = algosdk.generateAccount();
  const address = kp.addr.toString();
  return [
    {
      id: 'file-1',
      address,
      publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
        'hex'
      ),
      type: AccountType.STANDARD,
      label: 'file-1',
      color: '#000000',
      isHidden: false,
      createdAt: new Date().toISOString(),
      mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
      hasBackup: true,
    } as unknown as BackupAccountData,
  ];
}

/** A device with an old PIN and no accounts, booted to the setup session. */
async function bootWithOldPin() {
  await AccountSecureStorage.setupPin(FIXTURE_PIN, 'pin');
  const rendered = await renderHook(() => useAuth(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <AuthProvider>{children}</AuthProvider>
    ),
  });
  await waitFor(() =>
    expect(rendered.result.current.authState).toMatchObject({
      authChecked: true,
      hasPin: true,
      isLocked: false,
    })
  );
  return rendered;
}

beforeEach(() => {
  mockPlatform.__secure.clear();
  mockPlatform.__kv.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  SessionKeyVault.clear();
  AppLockSignal.setUnlocked(false);
  jest.restoreAllMocks();
});

describe.each([
  ['the restore', () => removeOldPinForRestore(backupFile())],
  ['PIN setup', () => removePinKeptForFoundAccounts()],
  ['the orphan PIN cleanup', () => clearOrphanPin()],
])('%s removes the old PIN', (_name, remove) => {
  it('then a lock: the setup session stays unlocked', async () => {
    const { result } = await bootWithOldPin();

    await act(async () => remove());
    await act(async () => result.current.lock());

    expect(result.current.authState).toMatchObject({
      hasPin: false,
      isLocked: false,
      isAuthenticated: true,
    });
    expect(AppLockSignal.isUnlocked()).toBe(true);
  });

  it('after a lock: the auth check returns to the setup session', async () => {
    const { result } = await bootWithOldPin();
    await act(async () => result.current.lock());
    expect(result.current.authState.isLocked).toBe(true);

    await act(async () => remove());

    await waitFor(() =>
      expect(result.current.authState).toMatchObject({
        hasPin: false,
        isLocked: false,
        isAuthenticated: true,
        securityUnavailable: false,
      })
    );
    expect(AppLockSignal.isUnlocked()).toBe(true);
  });
});
