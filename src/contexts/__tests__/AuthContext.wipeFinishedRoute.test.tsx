/**
 * TASK-590: an unlock on the lock screen that finds an unfinished Delete
 * Everything finishes the wipe, and the verdict after it (no wallet, no PIN)
 * lifts the root cover. The navigator under the cover must already be on
 * Onboarding by then, so the wipe finish calls a registered handler while the
 * auth state is still the locked state the check started from.
 *
 * Every secure-store leaf, the wipe orchestrator and its notices are mocked; no
 * key material is used. The PIN below is a throwaway string.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';

import { AuthProvider, useAuth, type AuthState } from '../AuthContext';

import { MultiAccountWalletService } from '@/services/wallet';
import { reconcileCrossStoreHalfState } from '@/services/wallet/crossStoreReconcile';
import { AccountSecureStorage } from '@/services/secure';
import { isWipeInFlight, wipeAllLocalData } from '@/services/wipe';
import { WipeCachesIncompleteError, WipeIncompleteError } from '@/types/wallet';

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: jest.fn(),
    hasWalletWithAccountsStrict: jest.fn(),
    hasKeyBearingAccountStrict: jest.fn(),
  },
}));
jest.mock('@/services/wallet/crossStoreReconcile', () => ({
  reconcileCrossStoreHalfState: jest.fn(),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    hasPin: jest.fn(),
    hasPinStrict: jest.fn(),
    isBiometricEnabled: jest.fn(),
    getPinTimeout: jest.fn(),
    verifyPin: jest.fn(),
    getCredentialSource: jest.fn(),
    migrateAllAccountsToV2: jest.fn(),
    readWipeIntentStrict: jest.fn(),
  },
}));
jest.mock('@/services/wipe', () => ({
  wipeAllLocalData: jest.fn(),
  isWipeInFlight: jest.fn(),
}));
jest.mock('@/services/wipe/notices', () => ({
  showWipeCompleteNotice: jest.fn(),
  showWipeIncompleteNotice: jest.fn(),
  isCacheOnlyWipeFailure: jest.requireActual('@/services/wipe/notices')
    .isCacheOnlyWipeFailure,
}));
jest.mock('@/services/secure/pinSetupPending', () => ({
  isPinSetupPending: jest.fn(async () => false),
  clearPinSetupPending: jest.fn(async () => true),
  isSetupResumeState: jest.requireActual('@/services/secure/pinSetupPending')
    .isSetupResumeState,
}));
jest.mock('@/services/secure/SessionKeyVault', () => ({
  SessionKeyVault: {
    set: jest.fn(),
    clear: jest.fn(),
    currentEpoch: jest.fn(() => 7),
    isUnlocked: jest.fn(() => true),
    subscribe: jest.fn(() => () => {}),
    getSecret: jest.fn(() => null),
    getSecretSource: jest.fn(() => 'pin'),
  },
}));
jest.mock('@/services/walletconnect/queueReviewKeys', () => ({
  openReviewKeys: jest.fn(() => []),
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/secure/sessionTeardown', () => ({
  enterLockedState: jest.fn(),
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: {
    setUnlocked: jest.fn(),
    isUnlocked: jest.fn(() => true),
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

const mockHasWalletStrict = jest.mocked(
  MultiAccountWalletService.hasWalletWithAccountsStrict
);
const mockHasKeyBearing = jest.mocked(
  MultiAccountWalletService.hasKeyBearingAccountStrict
);
const mockHasPinStrict = jest.mocked(AccountSecureStorage.hasPinStrict);
const mockVerifyPin = jest.mocked(AccountSecureStorage.verifyPin);
const mockReadWipeIntent = jest.mocked(
  AccountSecureStorage.readWipeIntentStrict
);
const mockWipe = jest.mocked(wipeAllLocalData);

const TEST_PIN = '123456';

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <AuthProvider>{children}</AuthProvider>
);

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
};

// The consumer keeps a ref to the auth state it last rendered with, so a
// handler can record what consumers saw at the moment it ran.
const mount = async () => {
  const seen: { current: AuthState | null } = { current: null };
  const rendered = await renderHook(
    () => {
      const auth = useAuth();
      seen.current = auth.authState;
      return auth;
    },
    { wrapper }
  );
  await flush();
  return { ...rendered, seen };
};

// A locked wallet whose next unlock finds a pending wipe that leaves nothing.
const arrangePendingWipe = () => {
  mockReadWipeIntent.mockResolvedValue(true);
  mockHasWalletStrict.mockResolvedValue(false);
  mockHasPinStrict.mockResolvedValue(false);
};

const unlock = async (result: { current: ReturnType<typeof useAuth> }) => {
  let outcome: boolean | undefined;
  await act(async () => {
    outcome = await result.current.unlock(TEST_PIN);
  });
  await flush();
  return outcome;
};

const expectSetupVerdict = (state: AuthState) => {
  expect(state.isLocked).toBe(false);
  expect(state.isAuthenticated).toBe(true);
  expect(state.hasWallet).toBe(false);
  expect(state.securityUnavailable).toBe(false);
};

let errorSpy: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(() => ({ remove: () => {} }) as never);
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.mocked(reconcileCrossStoreHalfState).mockResolvedValue({
    ran: true,
    orphanSecretsDeleted: [],
    phantomAccountsPruned: [],
    staleJournalDropped: [],
  } as never);
  mockHasWalletStrict.mockResolvedValue(true);
  mockHasPinStrict.mockResolvedValue(true);
  mockHasKeyBearing.mockResolvedValue(false);
  jest.mocked(AccountSecureStorage.isBiometricEnabled).mockResolvedValue(false);
  jest.mocked(AccountSecureStorage.getPinTimeout).mockResolvedValue(5);
  mockVerifyPin.mockResolvedValue(true);
  jest
    .mocked(AccountSecureStorage.getCredentialSource)
    .mockResolvedValue('pin');
  jest
    .mocked(AccountSecureStorage.migrateAllAccountsToV2)
    .mockResolvedValue(undefined as never);
  mockReadWipeIntent.mockResolvedValue(false);
  mockWipe.mockReset();
  mockWipe.mockResolvedValue(undefined);
  jest.mocked(isWipeInFlight).mockReturnValue(false);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('an unlock that finishes a pending wipe calls the wipe-finished handler', () => {
  test('a finished wipe calls it once, before any read the verdict is built from', async () => {
    const { result } = await mount();
    expect(result.current.authState.isLocked).toBe(true);
    // The rendered state cannot show the order: one act() holds every render
    // until unlock() returns. The reads that follow the wipe can: the verdict
    // that lifts the cover is set only after them.
    const order: string[] = [];
    const handler = jest.fn(() => {
      order.push('handler');
    });
    result.current.registerWipeFinishedHandler(handler);
    arrangePendingWipe();
    mockWipe.mockImplementation(async () => {
      order.push('wipe');
    });
    jest
      .mocked(AccountSecureStorage.isBiometricEnabled)
      .mockImplementation(async () => {
        order.push('display read');
        return false;
      });
    mockHasWalletStrict.mockImplementation(async () => {
      order.push('lock read');
      return false;
    });

    const outcome = await unlock(result);

    expect(outcome).toBe(false);
    expect(mockWipe).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(order.slice(0, 2)).toEqual(['wipe', 'handler']);
    expect(order).toContain('display read');
    expect(order).toContain('lock read');
    expect(mockVerifyPin).not.toHaveBeenCalled();
    expectSetupVerdict(result.current.authState);
  });

  test('a wipe that left only library caches calls it once', async () => {
    const { result } = await mount();
    const handler = jest.fn();
    result.current.registerWipeFinishedHandler(handler);
    arrangePendingWipe();
    mockWipe.mockRejectedValue(new WipeCachesIncompleteError(['cache:http']));

    const outcome = await unlock(result);

    expect(outcome).toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
    expectSetupVerdict(result.current.authState);
  });

  test('a wipe that fails closed does not call it and lands on recovery', async () => {
    const { result } = await mount();
    const handler = jest.fn();
    result.current.registerWipeFinishedHandler(handler);
    arrangePendingWipe();
    mockWipe.mockRejectedValue(new WipeIncompleteError(['k']));

    const outcome = await unlock(result);

    expect(outcome).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    expect(result.current.authState.securityUnavailable).toBe(true);
    expect(result.current.authState.isLocked).toBe(true);
  });

  test('with no wipe pending the unlock verifies the PIN and does not call it', async () => {
    const { result } = await mount();
    const handler = jest.fn();
    result.current.registerWipeFinishedHandler(handler);

    const outcome = await unlock(result);

    expect(outcome).toBe(true);
    expect(mockVerifyPin).toHaveBeenCalledWith(TEST_PIN);
    expect(mockWipe).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  test('a handler that throws is logged and changes nothing else', async () => {
    const { result } = await mount();
    const handler = jest.fn(() => {
      throw new Error('navigator gone');
    });
    result.current.registerWipeFinishedHandler(handler);
    arrangePendingWipe();

    const outcome = await unlock(result);

    expect(outcome).toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      'Wipe-finished handler error:',
      expect.anything()
    );
    expectSetupVerdict(result.current.authState);
  });

  test('a stale unregister never clears a newer handler; the current one clears it', async () => {
    const { result } = await mount();
    const first = jest.fn();
    const second = jest.fn();
    const unregisterFirst = result.current.registerWipeFinishedHandler(first);
    const unregisterSecond = result.current.registerWipeFinishedHandler(second);
    unregisterFirst();
    arrangePendingWipe();

    await unlock(result);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    unregisterSecond();
    // Back to a locked wallet (the setup session has no PIN to lock with, so a
    // recheck that finds a wallet and a PIN lands locked), then finish another
    // pending wipe.
    mockReadWipeIntent.mockResolvedValue(false);
    mockHasWalletStrict.mockResolvedValue(true);
    mockHasPinStrict.mockResolvedValue(true);
    await act(async () => {
      await result.current.recheckAuthState();
    });
    await flush();
    expect(result.current.authState.isLocked).toBe(true);
    arrangePendingWipe();

    await unlock(result);

    expect(mockWipe).toHaveBeenCalledTimes(2);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  test('a boot that finds the wipe pending with no handler registered finishes it and lands on setup', async () => {
    arrangePendingWipe();

    const { result } = await mount();

    expect(mockWipe).toHaveBeenCalledTimes(1);
    expect(result.current.authState.authChecked).toBe(true);
    expectSetupVerdict(result.current.authState);
  });
});
