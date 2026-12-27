/**
 * First-time PIN setup leaves the vault empty. Onboarding needs a subsequent
 * unlock to give the wallet a session ID and access to its keys.
 * SECURITY NOTE: Only test PINs are used, with no real key material.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AuthProvider, useAuth } from '../AuthContext';
import { AccountSecureStorage } from '@/services/secure';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { MultiAccountWalletService } from '@/services/wallet';

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    hasWalletWithAccountsStrict: jest.fn(),
    hasKeyBearingAccountStrict: jest.fn(),
  },
}));
jest.mock('@/services/wallet/crossStoreReconcile', () => ({
  reconcileCrossStoreHalfState: async () => ({ phantomAccountsPruned: [] }),
}));
jest.mock('@/services/wallet/postUnlockSweep', () => ({
  runPostUnlockSweep: jest.fn(async () => {}),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    readWipeIntentStrict: async () => false,
    hasPinStrict: jest.fn(),
    isBiometricEnabled: async () => false,
    getPinTimeout: async () => 5,
    setupPin: jest.fn(async () => {}),
    verifyPin: jest.fn(),
    getCredentialSource: async () => 'pin',
  },
}));
jest.mock('@/services/secure/pinSetupPending', () => ({
  isPinSetupPending: async () => false,
  clearPinSetupPending: async () => true,
  isSetupResumeState: jest.requireActual('@/services/secure/pinSetupPending')
    .isSetupResumeState,
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/secure/sessionTeardown', () => ({
  enterLockedState: jest.fn(),
}));
jest.mock('@/services/walletconnect/queueReviewKeys', () => ({
  openReviewKeys: () => [],
}));
jest.mock('@/services/wipe', () => ({ isWipeInFlight: () => false }));
jest.mock('@/services/wipe/notices', () => ({}));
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

const TEST_PIN = '246810';

beforeEach(() => {
  jest
    .mocked(MultiAccountWalletService.hasWalletWithAccountsStrict)
    .mockResolvedValue(false);
  jest
    .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
    .mockResolvedValue(false);
  jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(false);
});

afterEach(() => {
  SessionKeyVault.clear();
});

async function setupFirstPin() {
  const { result } = await renderHook(() => useAuth(), {
    wrapper: ({ children }) => <AuthProvider>{children}</AuthProvider>,
  });
  await waitFor(() => expect(result.current.authState.authChecked).toBe(true));
  expect(result.current.authState).toMatchObject({
    hasPin: false,
    isAuthenticated: true,
    isLocked: false,
    sessionId: null,
  });
  await act(async () => {
    await result.current.setupPin(TEST_PIN);
  });
  expect(result.current.authState.hasPin).toBe(true);
  return result;
}

it('leaves the vault empty and session ID null after setupPin alone', async () => {
  const result = await setupFirstPin();
  expect(SessionKeyVault.isUnlocked()).toBe(false);
  expect(result.current.authState.sessionId).toBeNull();
});

it('fills the vault and starts a session with setupPin followed by unlock', async () => {
  const result = await setupFirstPin();
  jest
    .mocked(AccountSecureStorage.verifyPin)
    .mockImplementation(async (secret) => secret === TEST_PIN);
  await act(async () => {
    expect(await result.current.unlock(TEST_PIN)).toBe(true);
  });
  expect(SessionKeyVault.isUnlocked()).toBe(true);
  expect(result.current.authState.sessionId).toBe('test-session-id');
});

it('keeps biometrics on for the session when setup stored it before the unlock', async () => {
  const result = await setupFirstPin();
  jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValue(true);
  await act(async () => {
    result.current.noteBiometricsStored(true);
    expect(await result.current.unlock(TEST_PIN)).toBe(true);
  });
  expect(result.current.authState.biometricEnabled).toBe(true);
  await act(async () => result.current.lock());
  expect(result.current.authState).toMatchObject({
    isLocked: true,
    biometricEnabled: true,
  });
});

it('locks a key-bearing wallet on recheck after setup unlock fails', async () => {
  const result = await setupFirstPin();
  jest
    .mocked(MultiAccountWalletService.hasWalletWithAccountsStrict)
    .mockResolvedValue(true);
  jest
    .mocked(MultiAccountWalletService.hasKeyBearingAccountStrict)
    .mockResolvedValue(true);
  jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
  jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValueOnce(false);

  await act(async () => {
    expect(await result.current.unlock(TEST_PIN)).toBe(false);
    await result.current.recheckAuthState();
  });

  expect(result.current.authState).toMatchObject({
    isLocked: true,
    isAuthenticated: false,
    sessionId: null,
  });
  expect(SessionKeyVault.isUnlocked()).toBe(false);
});
