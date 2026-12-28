/** A lock during an opt-in, with the real authentication step. */
import React, { useState } from 'react';
import { Alert, AppState } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AccountSecureStorage } from '@/services/secure';
import { submitAsaOptIn } from '@/services/transactions/asa';
import { TransactionPendingError } from '@/types/network';
import { PENDING_TRANSACTION_ALERT } from '@/utils/errorMapping';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { closeSheets } from '@/utils/openSheets';
import {
  installCoveredAlerts,
  resetCoveredAlertsForTests,
} from '@/utils/coveredAlerts';
import { AppLockSignal } from '@/services/secure/appLockState';

jest.mock('@/store', () => ({
  useActiveAccount: () => ({ address: 'ADDR1' }),
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ refreshAllBalances: jest.fn() }),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'algorand-mainnet',
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
let mockBiometricEnabled = false;
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: mockBiometricEnabled } }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/network/NetworkBadge', () => () => null);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock(
  '@/components/common/KeyboardAwareScrollView',
  () => require('react-native').ScrollView
);
jest.mock('@/utils/haptics', () => ({ hapticNotify: jest.fn() }));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      searchAssets: async () => ({
        assets: [
          {
            assetId: 31566704,
            name: 'USD Coin',
            unitName: 'USDC',
            total: 900n,
            decimals: 0,
          },
        ],
      }),
      waitForConfirmation: async () => ({}),
    }),
  },
}));
jest.mock('@/services/transactions/asa', () => ({
  validateAsaOptIn: jest.fn(async () => ({ valid: true, mbrCost: 100000 })),
  submitAsaOptIn: jest.fn(),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    verifyPin: jest.fn(),
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
  },
}));
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(),
}));

import AssetOptInModal from '../AssetOptInModal';

const cover = (next: boolean) => act(async () => setCovered(next));
const verifyPin = jest.mocked(AccountSecureStorage.verifyPin);
const authenticate = jest.mocked(LocalAuthentication.authenticateAsync);
const submit = jest.mocked(submitAsaOptIn);
type Submitted = Awaited<ReturnType<typeof submitAsaOptIn>>;
const AUTH_TITLE = 'Authorize Asset Opt-In';
const PLACEHOLDER = 'Enter Asset ID or name';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const onClose = jest.fn();
const onSuccess = jest.fn();
/** The caller: with `closes`, onClose hides the sheet as HomeScreen does. */
function Host({ closes }: { closes: boolean }) {
  const [visible, setVisible] = useState(true);
  return (
    <AssetOptInModal
      visible={visible}
      onClose={() => {
        onClose();
        if (closes) setVisible(false);
      }}
      onSuccess={onSuccess}
    />
  );
}
/** Search, select the asset and, unless told not to, open authentication. */
async function openAsset(authenticateNow = true, closes = false) {
  const view = await render(<Host closes={closes} />);
  await fireEvent.changeText(view.getByPlaceholderText(PLACEHOLDER), 'USDC');
  await fireEvent.press(view.getByRole('button', { name: 'Search assets' }));
  await fireEvent.press(view.getByText('USD Coin'));
  if (authenticateNow) {
    await fireEvent.press(view.getByRole('button', { name: 'Opt In' }));
    expect(view.getByText(AUTH_TITLE)).toBeTruthy();
  }
  return view;
}

beforeEach(() => {
  resetCoverForTests();
  onClose.mockClear();
  onSuccess.mockClear();
  verifyPin.mockReset();
  mockBiometricEnabled = false;
  submit.mockResolvedValue({ txId: 'TXID', confirmed: true });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  resetCoverForTests();
  jest.mocked(Alert.alert).mockRestore();
  jest.mocked(console.log).mockRestore();
});

it.each([false, true])(
  'a biometric result pending across a lock=%s',
  async (lock) => {
    mockBiometricEnabled = true;
    const prompt = deferred<LocalAuthentication.LocalAuthenticationResult>();
    authenticate.mockReturnValueOnce(prompt.promise);
    const view = await openAsset();
    expect(authenticate).toHaveBeenCalledTimes(1);

    if (lock) {
      await cover(true);
      await cover(false);
    }
    await act(async () => prompt.resolve({ success: true }));

    if (lock) {
      expect(view.queryByText(AUTH_TITLE)).toBeNull();
      expect(view.queryByText('Confirm')).toBeNull();
    } else {
      await fireEvent.press(view.getByText('Confirm'));
    }
    expect(submit).toHaveBeenCalledTimes(lock ? 0 : 1);
    expect(authenticate).toHaveBeenCalledTimes(1);
  }
);

it.each([false, true])('a PIN check pending across a lock=%s', async (lock) => {
  const check = deferred<boolean>();
  verifyPin.mockReturnValueOnce(check.promise);
  const view = await openAsset();
  for (const digit of ['1', '2', '3', '4', '5', '6'])
    await fireEvent.press(view.getByText(digit));
  expect(verifyPin).toHaveBeenCalledTimes(1);

  if (lock) {
    await cover(true);
    await cover(false);
  }
  await act(async () => check.resolve(true));

  if (lock) expect(view.queryByText(AUTH_TITLE)).toBeNull();
  expect(submit).toHaveBeenCalledTimes(lock ? 0 : 1);
});

it('a lock during a submit neither prompts nor submits again', async () => {
  mockBiometricEnabled = true;
  authenticate.mockResolvedValue({ success: true });
  const pending = deferred<Submitted>();
  submit.mockReturnValueOnce(pending.promise);
  const view = await openAsset();
  await fireEvent.press(view.getByText('Confirm'));
  expect(submit).toHaveBeenCalledTimes(1);

  await cover(true);
  await cover(false);
  expect(view.queryByText(AUTH_TITLE)).toBeNull();
  expect(
    view.getByRole('button', { name: 'Opt In', busy: true })
  ).toBeDisabled();
  expect(authenticate).toHaveBeenCalledTimes(1);

  await act(async () => pending.resolve({ txId: 'TXID', confirmed: true }));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(authenticate).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    'Success',
    'Successfully opted into USD Coin'
  );
});

it('keeps the search and the selected asset, hidden while covered', async () => {
  const view = await openAsset(false);
  await cover(true);
  expect(view.queryByText('USD Coin')).toBeNull();
  expect(view.queryByRole('button', { name: 'Opt In' })).toBeNull();

  await cover(false);
  expect(view.getByText('USD Coin')).toBeTruthy();
  expect(view.getByText('31566704')).toBeTruthy();
  expect(view.getByPlaceholderText(PLACEHOLDER).props.value).toBe('USDC');
  expect(view.getByRole('button', { name: 'Opt In' })).toBeEnabled();
  expect(onClose).not.toHaveBeenCalled();
});

const nativeModals = (view: Awaited<ReturnType<typeof openAsset>>) =>
  view.container.queryAll((node) => node.type === 'Modal');

it('authenticates inside its own native Modal, not a second one', async () => {
  const view = await openAsset();
  expect(nativeModals(view)).toHaveLength(1);
});

it.each([false, true])(
  'the Android back button leaves a pending PIN check=%s unused',
  async (pending) => {
    const check = deferred<boolean>();
    verifyPin.mockReturnValueOnce(check.promise);
    const view = await openAsset();
    if (pending)
      for (const digit of ['1', '2', '3', '4', '5', '6'])
        await fireEvent.press(view.getByText(digit));

    await fireEvent(nativeModals(view)[0], 'requestClose');
    expect(view.queryByText(AUTH_TITLE)).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => check.resolve(true));
    expect(submit).not.toHaveBeenCalled();

    await fireEvent(nativeModals(view)[0], 'requestClose');
    expect(onClose).toHaveBeenCalledTimes(1);
  }
);

it('stays open after a lock while an opt-in is being submitted', async () => {
  verifyPin.mockResolvedValueOnce(true);
  const pending = deferred<Submitted>();
  submit.mockReturnValueOnce(pending.promise);
  const view = await openAsset();
  for (const digit of ['1', '2', '3', '4', '5', '6'])
    await fireEvent.press(view.getByText(digit));
  expect(submit).toHaveBeenCalledTimes(1);
  await cover(true);
  await cover(false);

  const close = view.getByRole('button', { name: 'Close' });
  expect(close).toBeDisabled();
  await fireEvent.press(close);
  await fireEvent(nativeModals(view)[0], 'requestClose');
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => pending.resolve({ txId: 'TXID', confirmed: true }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

describe.each([
  ['a confirmed', null, 'Success'],
  [
    'a not yet confirmed',
    new TransactionPendingError('TXID'),
    PENDING_TRANSACTION_ALERT.title,
  ],
] as const)('%s opt-in', (_name, error, title) => {
  async function submitWithPin(closes: boolean) {
    verifyPin.mockResolvedValueOnce(true);
    const pending = deferred<Submitted>();
    submit.mockReturnValueOnce(
      pending.promise.then((submitted) => {
        if (error) throw error;
        return submitted;
      })
    );
    const view = await openAsset(true, closes);
    for (const digit of ['1', '2', '3', '4', '5', '6'])
      await fireEvent.press(view.getByText(digit));
    return { view, pending };
  }

  it('that ends under a lock closes the sheet before its alert', async () => {
    const { view, pending } = await submitWithPin(true);
    await cover(true);
    await act(async () => pending.resolve({ txId: 'TXID', confirmed: true }));

    expect(onSuccess).toHaveBeenCalledTimes(error ? 0 : 1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(jest.mocked(Alert.alert).mock.calls[0][0]).toBe(title);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(Alert.alert).mock.invocationCallOrder[0]
    );

    await cover(false);
    expect(view.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    expect(view.queryByRole('button', { name: 'Opt In' })).toBeNull();
  });

  // iOS keeps the sheet's content on screen while it slides away, so the
  // sheet is left visible here to see what it would show.
  it('closes its authentication step itself', async () => {
    const { view, pending } = await submitWithPin(false);
    expect(view.getByText(AUTH_TITLE)).toBeTruthy();
    await act(async () => pending.resolve({ txId: 'TXID', confirmed: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByText(AUTH_TITLE)).toBeNull();
  });
});

describe('with the alerts the app installs', () => {
  const initialState = AppState.currentState;
  afterEach(() => {
    jest.useRealTimers();
    resetCoveredAlertsForTests();
    AppLockSignal.setUnlocked(false);
    AppState.currentState = initialState;
  });

  it('an opt-in that confirms under a lock says so once, after the unlock', async () => {
    const native = jest.mocked(Alert.alert);
    installCoveredAlerts();
    AppState.currentState = 'active';
    AppLockSignal.setUnlocked(true);
    verifyPin.mockResolvedValueOnce(true);
    const pending = deferred<Submitted>();
    submit.mockReturnValueOnce(pending.promise);
    const view = await openAsset(true, true);
    for (const digit of ['1', '2', '3', '4', '5', '6'])
      await fireEvent.press(view.getByText(digit));
    expect(submit).toHaveBeenCalledTimes(1);

    AppLockSignal.setUnlocked(false);
    await cover(true);
    await act(async () => pending.resolve({ txId: 'TXID', confirmed: true }));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(native).not.toHaveBeenCalled();

    jest.useFakeTimers();
    AppLockSignal.setUnlocked(true);
    await cover(false);
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(native.mock.calls).toEqual([
      ['Success', 'Successfully opted into USD Coin'],
    ]);
  });
});

it('a link closes the sheet, but not once authentication is open', async () => {
  const view = await openAsset(false);
  await act(async () => closeSheets());
  expect(onClose).toHaveBeenCalledTimes(1);

  await fireEvent.press(view.getByRole('button', { name: 'Opt In' }));
  await act(async () => closeSheets());
  expect(view.getByText(AUTH_TITLE)).toBeTruthy();
  expect(onClose).toHaveBeenCalledTimes(1);
});
