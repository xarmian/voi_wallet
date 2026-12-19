/**
 * Security setup must start a wallet session or recheck the lock before Main
 * so the first recovery phrase reveal has an authenticated vault.
 * SECURITY NOTE: Only test PINs and a test passphrase are used, with no real key material.
 */
import {
  FAKE_MNEMONIC,
  mockAuthSetupPin,
  mockImportResolved,
  mockImportStandardAccount,
  mockPeekResolution,
  mockRecheckAuthState,
  mockRefresh,
  mockUnlock,
  renderScreen,
  submitPin,
} from './SecuritySetupScreen.harness';
import { act, fireEvent } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { AccountSecureStorage } from '@/services/secure';
import { AppLockSignal } from '@/services/secure/appLockState';
import { storeMnemonicSecret } from '@/utils/accountQRParser';

const TEST_PIN = '246810';

beforeEach(() => {
  AppLockSignal.setUnlocked(true);
});

afterEach(() => {
  AppLockSignal.setUnlocked(false);
});

function renderPhrase(params: Record<string, unknown> = {}) {
  return renderScreen({
    source: 'mnemonic',
    mnemonicSecretId: storeMnemonicSecret(FAKE_MNEMONIC),
    ...params,
  });
}

function expectUnlockBefore(leave: jest.Mock, secret = TEST_PIN) {
  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(mockUnlock).toHaveBeenCalledWith(secret, expect.any(Function));
  expect(mockUnlock.mock.invocationCallOrder[0]).toBeLessThan(
    leave.mock.invocationCallOrder[0]
  );
  expect(mockRecheckAuthState).not.toHaveBeenCalled();
}

it('unlocks a phrase import before navigating to Main', async () => {
  const { screen, navigation } = await renderPhrase();
  await submitPin(screen, TEST_PIN);

  expect(navigation.navigate).toHaveBeenCalledWith('Main');
  expectUnlockBefore(navigation.navigate);
  expect(screen.getByPlaceholderText('Enter PIN').props.value).toBe('');
  expect(screen.getByPlaceholderText('Confirm PIN').props.value).toBe('');
  const isCurrent = mockUnlock.mock.calls[0][1];
  expect(isCurrent()).toBe(true);
  await screen.unmount();
  expect(isCurrent()).toBe(false);
});

it('rechecks before Main when the wallet locks during phrase import', async () => {
  mockImportStandardAccount.mockImplementationOnce(async () => {
    AppLockSignal.setUnlocked(false);
    return { address: 'FAKEADDRESS' };
  });
  const { screen, navigation } = await renderPhrase();
  await submitPin(screen, TEST_PIN);

  expect(mockUnlock).toHaveBeenCalledTimes(0);
  expect(mockRecheckAuthState).toHaveBeenCalledTimes(1);
  expect(navigation.navigate).toHaveBeenCalledWith('Main');
  expect(mockRecheckAuthState.mock.invocationCallOrder[0]).toBeLessThan(
    navigation.navigate.mock.invocationCallOrder[0]
  );
  expect(screen.getByPlaceholderText('Enter PIN').props.value).toBe('');
  expect(screen.getByPlaceholderText('Confirm PIN').props.value).toBe('');
});

it('invalidates an in-flight unlock and rechecks before Main on lock', async () => {
  let current: boolean | undefined;
  mockUnlock.mockImplementationOnce(
    async (_secret, isCurrent: () => boolean) => {
      AppLockSignal.setUnlocked(false);
      current = isCurrent();
      return current;
    }
  );
  const { screen, navigation } = await renderPhrase();
  await submitPin(screen, TEST_PIN);

  expect(current).toBe(false);
  expect(mockRecheckAuthState).toHaveBeenCalledTimes(1);
  expect(navigation.navigate).toHaveBeenCalledWith('Main');
  expect(mockRecheckAuthState.mock.invocationCallOrder[0]).toBeLessThan(
    navigation.navigate.mock.invocationCallOrder[0]
  );
});

it('rechecks when the wallet locks before retrying create finalization', async () => {
  mockRefresh.mockRejectedValueOnce(new Error('refresh failed'));
  const { screen, navigation } = await renderPhrase({ source: 'create' });
  await submitPin(screen, TEST_PIN);

  const alert = jest.mocked(Alert.alert).mock.calls.at(-1);
  expect(alert?.[1]).toContain('Finishing setup failed');
  const retry = alert?.[2]?.find((button) => button.text === 'Retry');
  expect(retry?.onPress).toBeDefined();
  AppLockSignal.setUnlocked(false);
  await act(async () => retry?.onPress?.());

  expect(mockRefresh).toHaveBeenCalledTimes(2);
  expect(mockUnlock).toHaveBeenCalledTimes(0);
  expect(mockRecheckAuthState).toHaveBeenCalledTimes(1);
  expect(navigation.reset).toHaveBeenCalledWith({
    index: 0,
    routes: [{ name: 'Main' }],
  });
});

it('unlocks a phrase import when setup starts locked and stays locked', async () => {
  AppLockSignal.setUnlocked(false);
  const { screen, navigation } = await renderPhrase();
  await submitPin(screen, TEST_PIN);

  expect(navigation.navigate).toHaveBeenCalledWith('Main');
  expectUnlockBefore(navigation.navigate);
});

it('unlocks a verified create before resetting to Main', async () => {
  const { screen, navigation } = await renderPhrase({ source: 'create' });
  await submitPin(screen, TEST_PIN);

  expect(navigation.reset).toHaveBeenCalledWith({
    index: 0,
    routes: [{ name: 'Main' }],
  });
  expectUnlockBefore(navigation.reset);
});

it('unlocks with the entered passphrase', async () => {
  const passphrase = 'only a test passphrase';
  const { screen, navigation } = await renderPhrase();
  await fireEvent.press(screen.getByText('Passphrase'));
  for (const placeholder of ['Enter passphrase', 'Confirm passphrase']) {
    await fireEvent.changeText(
      screen.getByPlaceholderText(placeholder),
      passphrase
    );
  }
  await fireEvent.press(screen.getByTestId('complete-setup'));

  expect(navigation.navigate).toHaveBeenCalledWith('Main');
  expectUnlockBefore(navigation.navigate, passphrase);
});

it.each(['returns false', 'rejects', 'and recheck both reject'])(
  'rechecks before Main when unlock %s',
  async (failure) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const logs = [
      warn,
      jest.spyOn(console, 'error'),
      jest.spyOn(console, 'log'),
    ];
    if (failure === 'returns false') mockUnlock.mockResolvedValueOnce(false);
    else mockUnlock.mockRejectedValueOnce(new Error(TEST_PIN));
    if (failure === 'and recheck both reject') {
      mockRecheckAuthState.mockRejectedValueOnce(new Error(TEST_PIN));
    }
    const { screen, navigation } = await renderPhrase();
    await submitPin(screen, TEST_PIN);

    expect(mockUnlock).toHaveBeenCalledTimes(1);
    expect(mockRecheckAuthState).toHaveBeenCalledTimes(1);
    expect(navigation.navigate).toHaveBeenCalledWith('Main');
    const recheckOrder = mockRecheckAuthState.mock.invocationCallOrder[0];
    expect(mockUnlock.mock.invocationCallOrder[0]).toBeLessThan(recheckOrder);
    expect(recheckOrder).toBeLessThan(
      navigation.navigate.mock.invocationCallOrder[0]
    );
    expect(screen.getByPlaceholderText('Enter PIN').props.value).toBe('');
    expect(screen.getByPlaceholderText('Confirm PIN').props.value).toBe('');
    if (failure === 'and recheck both reject') {
      expect(warn).toHaveBeenCalledWith(expect.any(String));
    }
    for (const log of logs) {
      for (const arg of log.mock.calls.flat()) {
        expect(String(arg)).not.toContain(TEST_PIN);
      }
    }
  }
);

it.each(['qr', 'watch', 'ledger'])('unlocks %s before Main', async (source) => {
  const { screen, navigation } = await renderScreen({
    source,
    accounts:
      source === 'ledger'
        ? undefined
        : [
            {
              id: 'test-account',
              address: 'FAKEADDRESS',
              name: 'Test account',
              isValid: true,
              type: source === 'qr' ? 'standard' : 'watch',
              secretId:
                source === 'qr'
                  ? storeMnemonicSecret(FAKE_MNEMONIC)
                  : undefined,
            },
          ],
  });
  await submitPin(screen, TEST_PIN);

  expect(navigation.navigate).toHaveBeenCalledWith('Main');
  expectUnlockBefore(navigation.navigate);
});

it('unlocks with the verified existing PIN', async () => {
  jest.mocked(AccountSecureStorage.hasPinStrict).mockResolvedValue(true);
  jest
    .mocked(AccountSecureStorage.hasPinWrappedQuarantinedKeyStrict)
    .mockResolvedValue(true);
  jest.mocked(AccountSecureStorage.verifyPin).mockResolvedValue(true);
  const { screen, navigation } = await renderPhrase();
  await screen.findByText(/already has a PIN/);
  await fireEvent.changeText(
    screen.getByPlaceholderText('Enter PIN'),
    TEST_PIN
  );
  await fireEvent.press(screen.getByTestId('complete-setup'));

  expect(AccountSecureStorage.verifyPin).toHaveBeenCalledWith(TEST_PIN);
  expect(mockAuthSetupPin).not.toHaveBeenCalled();
  expect(navigation.navigate).toHaveBeenCalledWith('Main');
  expectUnlockBefore(navigation.navigate);
});

it.each(['mnemonic', 'create'])(
  'stays in setup after a failed %s import',
  async (source) => {
    mockImportStandardAccount.mockRejectedValueOnce(new Error('import failed'));
    const { screen, navigation } = await renderPhrase({ source });
    await submitPin(screen, TEST_PIN);

    expect(mockImportStandardAccount).toHaveBeenCalledTimes(1);
    expect(mockUnlock).not.toHaveBeenCalled();
    expect(mockRecheckAuthState).not.toHaveBeenCalled();
    expect(navigation.navigate).not.toHaveBeenCalled();
    expect(navigation.reset).not.toHaveBeenCalled();
  }
);

it.each(['mnemonic', 'create'])(
  'unlocks before resetting to Main when adding an account via %s',
  async (source) => {
    const { screen, navigation } = await renderPhrase({
      source,
      addingAccount: true,
    });
    await submitPin(screen, TEST_PIN);

    expect(navigation.reset).toHaveBeenCalledWith({
      index: 0,
      routes: [{ name: 'Main', params: { screen: 'Home' } }],
    });
    expectUnlockBefore(navigation.reset);
  }
);

it('unlocks after importing a post-quantum plan and before Main', async () => {
  mockPeekResolution.mockReturnValueOnce({
    decision: { kind: 'ask', couldNotCheck: false },
  });
  mockImportResolved.mockResolvedValueOnce({
    added: [{ kind: 'post-quantum', address: 'F' }],
    alreadyPresent: [],
  });
  const { screen, navigation } = await renderPhrase({
    postQuantumPlan: 'post-quantum',
  });
  await submitPin(screen, TEST_PIN);

  expect(navigation.navigate).toHaveBeenCalledWith('Main');
  expectUnlockBefore(navigation.navigate);
  expect(mockImportResolved.mock.invocationCallOrder[0]).toBeLessThan(
    mockUnlock.mock.invocationCallOrder[0]
  );
});
