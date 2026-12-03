import { AppState } from 'react-native';
import { errorKind } from '@/utils/logRedaction';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AppLockSignal } from '@/services/secure/appLockState';
import { reviewGrant, REVIEW_IDLE_MS } from '../reviewGrant';

jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    verifyPin: jest.fn(async () => true),
    getCredentialSource: jest.fn(async () => 'pin'),
    isBiometricEnabled: jest.fn(async () => true),
    getBiometricSecret: jest.fn(async () => ({
      secret: 'fixture',
      secretSource: 'pin',
    })),
    // The stored PIN credential verifies the biometric fixture secret.
    checkBiometricSecretCurrent: jest.fn(async () => 'current'),
    clearPrivateKeyCache: jest.fn(),
  },
}));
jest.mock('@/services/messaging/keyDerivation', () => ({
  clearMessagingKeyCache: jest.fn(),
}));

beforeEach(() => {
  jest.useFakeTimers();
  AppLockSignal.setUnlocked(false);
  reviewGrant.revoke();
});
afterEach(() => {
  reviewGrant.revoke();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// REGRESSION R7
it('requires fresh authentication when advancing to a request outside the capability', async () => {
  expect(await reviewGrant.unlock('one:1', { pin: '123456' })).toBe(true);
  expect(AppLockSignal.isUnlocked()).toBe(false);
  reviewGrant.bind('one:1', 'digest');
  expect(reviewGrant.consume('one:1', 'digest')).toBe(true);
  expect(reviewGrant.consume('one:1', 'digest')).toBe(false);
  expect(reviewGrant.isValid('two:2')).toBe(false);
  expect(await reviewGrant.unlock('two:2', { pin: '123456' })).toBe(true);
  expect(reviewGrant.isValid('one:1')).toBe(false);
  expect(AccountSecureStorage.verifyPin).toHaveBeenCalledTimes(2);
  reviewGrant.leave('two:2');
  expect(SessionKeyVault.isUnlocked()).toBe(false);
});
it('uses one biometric secret read and rejects other request keys and changed vault epochs', async () => {
  expect(await reviewGrant.unlock('one:1', { biometric: true })).toBe(true);
  expect(AccountSecureStorage.getBiometricSecret).toHaveBeenCalledTimes(1);
  expect(AccountSecureStorage.getBiometricSecret).toHaveBeenCalledWith(
    'Unlock to review WalletConnect requests'
  );
  expect(reviewGrant.isValid('other:2')).toBe(false);
  SessionKeyVault.clear();
  expect(reviewGrant.isValid('one:1')).toBe(false);
});
it('expires after idle timeout and clears keys', async () => {
  await reviewGrant.unlock('one:1', { pin: '123456' });
  jest.advanceTimersByTime(REVIEW_IDLE_MS);
  expect(reviewGrant.isValid('one:1')).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(false);
});
it('revokes on background and discards late biometric completions', async () => {
  let change!: (state: string) => void;
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, listener) => {
      change = () => listener('background');
      return { remove: jest.fn() };
    });
  await reviewGrant.unlock('one:1', { biometric: true });
  change('background');
  expect(reviewGrant.isValid('one:1')).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(false);
  let finish!: (value: any) => void;
  (AccountSecureStorage.getBiometricSecret as jest.Mock).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const pending = reviewGrant.unlock('one:1', { biometric: true });
  await Promise.resolve();
  reviewGrant.revoke();
  finish({ secret: 'fixture', secretSource: 'pin' });
  expect(await pending).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(false);
});

it('does not revive an expired sitting when a delayed touch arrives', async () => {
  await reviewGrant.unlock('one:1', { pin: '123456' });
  jest.setSystemTime(Date.now() + REVIEW_IDLE_MS + 1);
  reviewGrant.touch('one:1');
  expect(reviewGrant.isValid('one:1')).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(false);
});

it('does not clear the vault of a wallet unlocked normally', () => {
  AppLockSignal.setUnlocked(true);
  SessionKeyVault.set('fixture', 'pin');
  reviewGrant.revoke();
  expect(SessionKeyVault.isUnlocked()).toBe(true);
  SessionKeyVault.clear();
});

it('uses the stored passphrase kind for review', async () => {
  (AccountSecureStorage.getCredentialSource as jest.Mock).mockResolvedValueOnce(
    'passphrase'
  );
  expect(await reviewGrant.unlock('one:1', { pin: 'fixture passphrase' })).toBe(
    true
  );
  expect(SessionKeyVault.getSecretSource()).toBe('passphrase');
});

it('ends review immediately on an explicit re-lock, even before vault teardown', async () => {
  await reviewGrant.unlock('one:1', { pin: '123456' });
  AppLockSignal.setUnlocked(false);
  expect(reviewGrant.isValid('one:1')).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(false);
});

it('replaces the previous permission after authenticating a late request', async () => {
  expect(await reviewGrant.unlock('a:1', { pin: '123456' })).toBe(true);
  expect(await reviewGrant.unlock('b:2', { pin: '123456' })).toBe(true);
  expect(AccountSecureStorage.verifyPin).toHaveBeenCalledTimes(2);
  expect(reviewGrant.isValid('a:1')).toBe(false);
  expect(reviewGrant.isValid('b:2')).toBe(true);
});

it('ends the capability only when its last waiting request leaves', () => {
  SessionKeyVault.set('fixture', 'pin');
  AppLockSignal.setUnlocked(true);
  reviewGrant.mintForWaiting(['a:1', 'b:2']);

  reviewGrant.leave('b:2');
  expect(reviewGrant.isValid('a:1')).toBe(true);
  expect(SessionKeyVault.isUnlocked()).toBe(true);

  reviewGrant.leave('a:1');
  expect(reviewGrant.isValid('a:1')).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(true);
});

it('ignores a leave from a screen with no part in the sitting', async () => {
  let verify!: (value: boolean) => void;
  (AccountSecureStorage.verifyPin as jest.Mock).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        verify = resolve;
      })
  );
  const pending = reviewGrant.unlock('b:2', { pin: '123456' });
  await Promise.resolve();

  // e.g. the previous request's screen unmounting after a replace, or an
  // in-app signing screen (requestKey '').
  reviewGrant.leave('a:1');
  reviewGrant.leave('');
  verify(true);

  expect(await pending).toBe(true);
  expect(reviewGrant.isValid('b:2')).toBe(true);
});

it('aborts a request’s own in-flight unlock when its screen leaves', async () => {
  let verify!: (value: boolean) => void;
  (AccountSecureStorage.verifyPin as jest.Mock).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        verify = resolve;
      })
  );
  const pending = reviewGrant.unlock('b:2', { pin: '123456' });
  await Promise.resolve();

  reviewGrant.leave('b:2');
  verify(true);

  expect(await pending).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(false);
});

// DEFECT: settlement spends a locked permission until the screen handles its outcome.
it('settledPermissionCannotBeConsumedAgain', async () => {
  await reviewGrant.unlock('a:1', { pin: '123456' });
  reviewGrant.bind('a:1', 'digest');
  expect(reviewGrant.consume('a:1', 'digest')).toBe(true);
  reviewGrant.pauseIdle('a:1');
  reviewGrant.settle('a:1');
  expect(reviewGrant.isLockedSitting('a:1')).toBe(true);
  expect(reviewGrant.isValid('a:1')).toBe(true);
  expect(reviewGrant.isUnspent('a:1')).toBe(false);
  expect(reviewGrant.consume('a:1', 'digest')).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(true);
  jest.advanceTimersByTime(60_001);
  expect(reviewGrant.isValid('a:1')).toBe(false);
  expect(SessionKeyVault.isUnlocked()).toBe(false);
});

// REGRESSION R7
it('requires fresh authentication for a proposal arriving after a signing review', async () => {
  const { walletConnectProposalKey } = require('../reviewGrant');
  const proposalKey = walletConnectProposalKey('pairing-1', 9);
  expect(await reviewGrant.unlock('sign:1', { pin: '123456' })).toBe(true);
  expect(reviewGrant.isValid(proposalKey)).toBe(false);
  reviewGrant.leave('sign:1');
  expect(reviewGrant.isValid(proposalKey)).toBe(false);
  expect(await reviewGrant.unlock(proposalKey, { pin: '123456' })).toBe(true);
  expect(AccountSecureStorage.verifyPin).toHaveBeenCalledTimes(2);
});

it.each(['mintForWaiting', 'revoke'] as const)(
  '%s isolates throwing subscribers and warns with only the error kind',
  (operation) => {
    AppLockSignal.setUnlocked(true);
    SessionKeyVault.set('fixture', 'pin');
    reviewGrant.mintForWaiting(['a:1']);
    const error = new TypeError('private listener details');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const unsubscribeFirst = reviewGrant.subscribe(() => {
      throw error;
    });
    const second = jest.fn();
    const unsubscribeSecond = reviewGrant.subscribe(second);
    try {
      expect(() => {
        if (operation === 'mintForWaiting') reviewGrant.mintForWaiting(['b:2']);
        else reviewGrant.revoke();
      }).not.toThrow();
      expect(second).toHaveBeenCalled();
      expect(warn.mock.calls).toEqual(
        Array.from({ length: operation === 'mintForWaiting' ? 2 : 1 }, () => [
          '[reviewGrant] listener failed',
          errorKind(error),
        ])
      );
      expect(reviewGrant.isValid('b:2')).toBe(operation === 'mintForWaiting');
    } finally {
      unsubscribeFirst();
      unsubscribeSecond();
      SessionKeyVault.clear();
    }
  }
);
