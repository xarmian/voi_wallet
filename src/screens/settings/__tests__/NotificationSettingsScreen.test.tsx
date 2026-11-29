// TASK-565: when notifications are off for the app in device settings and the
// app can no longer ask, the screen says so and opens the device settings. A
// return to the app re-reads the permission, so turning it on there clears the
// notice.
//
// TASK-603: the master switch reflects the stored subscription as well as the
// permission. Disable writes an "off" row rather than deleting it, so the next
// launch's insert-if-absent pass cannot re-subscribe the account.

import React from 'react';
import { Alert, AppState, AppStateStatus, Linking } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import NotificationSettingsScreen from '../NotificationSettingsScreen';

const NOTICE = 'Notifications are off for Voi Wallet in your device settings.';

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
}));
const mockGetPermissionState = jest.fn();
const mockGetSubscription = jest.fn();
const mockDisableAccount = jest.fn();
const mockUnsubscribeAccount = jest.fn();
const mockSubscribeAccount = jest.fn();
const mockUpdatePreferences = jest.fn();
jest.mock('@/services/notifications', () => {
  const types = jest.requireActual('@/services/notifications/types');
  return {
    ...types,
    notificationService: {
      getPermissionState: () => mockGetPermissionState(),
      getPreferences: jest.fn(async () => null),
      getSubscription: (address: string) => mockGetSubscription(address),
      disableAccount: (address: string, keep: unknown) =>
        mockDisableAccount(address, keep),
      unsubscribeAccount: (address: string) => mockUnsubscribeAccount(address),
      subscribeAccount: (address: string, prefs: unknown) =>
        mockSubscribeAccount(address, prefs),
      updatePreferences: (address: string, prefs: unknown) =>
        mockUpdatePreferences(address, prefs),
      initialize: jest.fn(async () => {}),
      registerPushToken: jest.fn(async () => 'push-token'),
    },
  };
});
jest.mock('@/services/supabase', () => ({ isSupabaseConfigured: () => true }));
const mockAccount = { id: 'a1', address: 'ADDR1', type: 'standard' };
const mockAccountB = { id: 'a2', address: 'ADDR2', type: 'standard' };
let mockActiveAccount: { id: string; address: string; type: string } =
  mockAccount;
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
  useAccounts: () => [mockActiveAccount, mockAccountB],
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});
jest.mock('@/components/common/UniversalHeader', () => () => null);
// Capture the picker's select callback so a test can change the account.
const mockModal: { onAccountSelect?: (accountId: string) => void } = {};
jest.mock(
  '@/components/account/AccountListModal',
  () => (props: { onAccountSelect: (accountId: string) => void }) => {
    mockModal.onAccountSelect = props.onAccountSelect;
    return null;
  }
);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));

let appStateListeners: ((state: AppStateStatus) => void)[];

beforeEach(() => {
  jest.clearAllMocks();
  mockActiveAccount = mockAccount;
  mockModal.onAccountSelect = undefined;
  mockGetSubscription.mockResolvedValue({ state: 'absent' });
  mockDisableAccount.mockResolvedValue(true);
  mockUnsubscribeAccount.mockResolvedValue(true);
  mockSubscribeAccount.mockResolvedValue(true);
  mockUpdatePreferences.mockResolvedValue(true);
  appStateListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    listener: (state: AppStateStatus) => void
  ) => {
    appStateListeners.push(listener);
    return {
      remove: () => {
        appStateListeners = appStateListeners.filter((l) => l !== listener);
      },
    };
  }) as typeof AppState.addEventListener);
  jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

const mount = async () => {
  const view = await render(<NotificationSettingsScreen />);
  await act(async () => {});
  return view;
};

it('shows the device-settings notice when denied and the app cannot ask again; Open Settings opens them', async () => {
  mockGetPermissionState.mockResolvedValue({
    status: 'denied',
    canAskAgain: false,
  });
  const view = await mount();

  expect(view.getByText(NOTICE)).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Open Settings' }));
  expect(Linking.openSettings).toHaveBeenCalledTimes(1);
});

it.each([
  ['granted', true],
  ['undetermined', true],
  ['denied', true],
] as const)(
  'shows no notice when permission is %s and the app can ask again (canAskAgain %s)',
  async (status, canAskAgain) => {
    mockGetPermissionState.mockResolvedValue({ status, canAskAgain });
    const view = await mount();

    expect(view.getByText('Enable Push Notifications')).toBeTruthy();
    expect(view.queryByText(NOTICE)).toBeNull();
    expect(view.queryByRole('button', { name: 'Open Settings' })).toBeNull();
  }
);

it('shows no notice when permission is granted even if canAskAgain is false', async () => {
  mockGetPermissionState.mockResolvedValue({
    status: 'granted',
    canAskAgain: false,
  });
  const view = await mount();

  expect(view.getByText('Enable Push Notifications')).toBeTruthy();
  expect(view.queryByText(NOTICE)).toBeNull();
});

it('clears the notice when the app returns active with permission turned on', async () => {
  mockGetPermissionState.mockResolvedValue({
    status: 'denied',
    canAskAgain: false,
  });
  const view = await mount();
  expect(view.getByText(NOTICE)).toBeTruthy();

  mockGetPermissionState.mockResolvedValue({
    status: 'granted',
    canAskAgain: true,
  });
  await act(async () => {
    appStateListeners.forEach((listener) => listener('active'));
  });

  expect(view.queryByText(NOTICE)).toBeNull();
});

it('shows the notice when the app returns active after permission was turned off', async () => {
  mockGetPermissionState.mockResolvedValue({
    status: 'granted',
    canAskAgain: true,
  });
  const view = await mount();
  expect(view.queryByText(NOTICE)).toBeNull();

  mockGetPermissionState.mockResolvedValue({
    status: 'denied',
    canAskAgain: false,
  });
  await act(async () => {
    appStateListeners.forEach((listener) => listener('background'));
  });
  expect(view.queryByText(NOTICE)).toBeNull();
  await act(async () => {
    appStateListeners.forEach((listener) => listener('active'));
  });

  expect(view.getByText(NOTICE)).toBeTruthy();
});

it('ignores an older permission read that resolves after a newer one', async () => {
  // The mount read is slow and reports denied; the user turns permission on
  // and returns before it resolves, and that newer read reports granted.
  let resolveMountRead: (value: {
    status: string;
    canAskAgain: boolean;
  }) => void = () => {};
  mockGetPermissionState.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveMountRead = resolve;
    })
  );
  const view = await mount();

  mockGetPermissionState.mockResolvedValue({
    status: 'granted',
    canAskAgain: true,
  });
  await act(async () => {
    appStateListeners.forEach((listener) => listener('active'));
  });
  expect(view.queryByText(NOTICE)).toBeNull();

  await act(async () => {
    resolveMountRead({ status: 'denied', canAskAgain: false });
  });

  expect(view.queryByText(NOTICE)).toBeNull();
});

// --- TASK-603: the master switch and the per-account opt-out ---------------

const ON_PREFS = {
  messages: true,
  voiPayments: true,
  blockRewards: false,
  arc200Transfers: true,
  arc72Transfers: true,
  outgoingConfirmations: false,
  priceAlerts: false,
  minVoiAmount: 0,
  minArc200Amount: 0,
  priceAlertThreshold: 5,
};

const OFF_PREFS = {
  messages: false,
  voiPayments: false,
  blockRewards: false,
  arc200Transfers: false,
  arc72Transfers: false,
  outgoingConfirmations: false,
  priceAlerts: false,
  minVoiAmount: 3_000_000,
  minArc200Amount: 4,
  priceAlertThreshold: 6,
};

const GRANTED = { status: 'granted', canAskAgain: true };

const masterSwitch = (view: Awaited<ReturnType<typeof mount>>) =>
  view.getAllByRole('switch')[0];

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

/** Confirm the Disable alert by pressing its destructive button. */
const confirmDestructiveAlerts = () =>
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((b) => b.style === 'destructive')?.onPress?.();
  });

it('shows the switch off for a granted permission and an off row', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: OFF_PREFS,
  });
  const view = await mount();

  expect(masterSwitch(view)).not.toBeChecked();
});

it('shows the switch off for a granted permission and no row', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({ state: 'absent' });
  const view = await mount();

  expect(masterSwitch(view)).not.toBeChecked();
});

it('shows the switch on for a granted permission and a row with a flag on', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: { ...OFF_PREFS, arc72Transfers: true },
  });
  const view = await mount();

  expect(masterSwitch(view)).toBeChecked();
  expect(masterSwitch(view).props.disabled).toBe(false);
});

it('Disable writes an off row instead of deleting it, and the switch ends off', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: { ...ON_PREFS, minVoiAmount: 9_000_000 },
  });
  const view = await mount();
  expect(masterSwitch(view)).toBeChecked();
  confirmDestructiveAlerts();

  await fireEvent(masterSwitch(view), 'valueChange', false);
  await act(async () => {});

  expect(mockDisableAccount).toHaveBeenCalledWith('ADDR1', {
    ...ON_PREFS,
    minVoiAmount: 9_000_000,
  });
  expect(mockUnsubscribeAccount).not.toHaveBeenCalled();
  expect(masterSwitch(view)).not.toBeChecked();
});

// Switch order: master, messages, VOI, block rewards, ARC-200, NFT, outgoing.
const nftSwitch = (view: Awaited<ReturnType<typeof mount>>) =>
  view.getAllByRole('switch')[5];

it('Disable waits for a preference write in flight before writing the off row', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  const view = await mount();
  expect(nftSwitch(view)).toBeChecked();
  const write = deferred<boolean>();
  mockUpdatePreferences.mockReturnValue(write.promise);

  // Start the write and leave it in flight. fireEvent would wait for the
  // handler (and so for this write); the host switch's onChange calls
  // onValueChange without returning its promise.
  await act(async () => {
    nftSwitch(view).props.onChange({ nativeEvent: { value: false } });
  });
  expect(mockUpdatePreferences).toHaveBeenCalledTimes(1);
  confirmDestructiveAlerts();
  await fireEvent(masterSwitch(view), 'valueChange', false);
  await act(async () => {});
  expect(mockDisableAccount).not.toHaveBeenCalled();

  await act(async () => {
    write.resolve(true);
  });
  expect(mockDisableAccount).toHaveBeenCalledTimes(1);
});

it('sends no preference write while Disable is writing the off row', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  const view = await mount();
  const disable = deferred<boolean>();
  mockDisableAccount.mockReturnValue(disable.promise);
  confirmDestructiveAlerts();

  await fireEvent(masterSwitch(view), 'valueChange', false);
  await act(async () => {});
  expect(mockDisableAccount).toHaveBeenCalledTimes(1);
  await fireEvent(nftSwitch(view), 'valueChange', true);
  expect(mockUpdatePreferences).not.toHaveBeenCalled();

  await act(async () => {
    disable.resolve(true);
  });
  expect(masterSwitch(view)).not.toBeChecked();
});

it('shows an error and keeps the switch on when Disable fails', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  mockDisableAccount.mockResolvedValue(false);
  const view = await mount();
  const alert = confirmDestructiveAlerts();

  await fireEvent(masterSwitch(view), 'valueChange', false);
  await act(async () => {});

  expect(mockDisableAccount).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith(
    'Error',
    'Failed to disable notifications.'
  );
  expect(masterSwitch(view)).toBeChecked();
});

it('Enable from an off row subscribes with the defaults and the kept thresholds (messages off for a watch account)', async () => {
  mockActiveAccount = { id: 'w1', address: 'WATCH1', type: 'watch' };
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: OFF_PREFS,
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();
  expect(masterSwitch(view)).not.toBeChecked();

  await fireEvent(masterSwitch(view), 'valueChange', true);
  await act(async () => {});

  expect(mockSubscribeAccount).toHaveBeenCalledWith('WATCH1', {
    messages: false,
    voiPayments: true,
    blockRewards: false,
    arc200Transfers: true,
    arc72Transfers: true,
    outgoingConfirmations: false,
    priceAlerts: false,
    minVoiAmount: OFF_PREFS.minVoiAmount,
    minArc200Amount: OFF_PREFS.minArc200Amount,
    priceAlertThreshold: OFF_PREFS.priceAlertThreshold,
  });
  expect(masterSwitch(view)).toBeChecked();
});

it('Enable with permission off but a row still on keeps the stored choices', async () => {
  const custom = {
    ...ON_PREFS,
    voiPayments: false,
    outgoingConfirmations: true,
  };
  mockGetPermissionState.mockResolvedValue({
    status: 'denied',
    canAskAgain: true,
  });
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: custom,
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();
  expect(masterSwitch(view)).not.toBeChecked();

  await fireEvent(masterSwitch(view), 'valueChange', true);
  await act(async () => {});

  expect(mockSubscribeAccount).toHaveBeenCalledWith('ADDR1', custom);
  expect(masterSwitch(view)).toBeChecked();
});

it('keeps the switch off and shows an error when the Enable write fails', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({ state: 'absent' });
  mockSubscribeAccount.mockResolvedValue(false);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();

  await fireEvent(masterSwitch(view), 'valueChange', true);
  await act(async () => {});

  expect(mockSubscribeAccount).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith(
    'Error',
    'Failed to enable notifications. Please try again.'
  );
  expect(masterSwitch(view)).not.toBeChecked();
});

it('ignores an older load that resolves after a newer one', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  const view = await mount();
  expect(masterSwitch(view)).toBeChecked();
  const select = mockModal.onAccountSelect!;

  // Switch to B (slow, would say on), then straight back to A (says off).
  const slowB = deferred<unknown>();
  const fastA = deferred<unknown>();
  mockGetSubscription.mockImplementation((address: string) =>
    address === 'ADDR2' ? slowB.promise : fastA.promise
  );
  await act(async () => {
    select('a2');
  });
  await act(async () => {
    select('a1');
  });

  await act(async () => {
    fastA.resolve({ state: 'present', preferences: OFF_PREFS });
  });
  expect(masterSwitch(view)).not.toBeChecked();

  await act(async () => {
    slowB.resolve({ state: 'present', preferences: ON_PREFS });
  });
  expect(masterSwitch(view)).not.toBeChecked();
});

it('turns the switch off when the app returns active with permission revoked', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  const view = await mount();
  expect(masterSwitch(view)).toBeChecked();

  mockGetPermissionState.mockResolvedValue({
    status: 'denied',
    canAskAgain: true,
  });
  await act(async () => {
    appStateListeners.forEach((listener) => listener('active'));
  });

  expect(masterSwitch(view)).not.toBeChecked();
});

it('disables the switch when the subscription read fails', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({ state: 'error' });
  const view = await mount();

  // The iOS host switch carries `disabled` as a plain prop, which
  // toBeDisabled (accessibility state only) does not read.
  expect(masterSwitch(view).props.disabled).toBe(true);
});

it('disables the switch, not the previous account state, when a later load throws', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  const view = await mount();
  expect(masterSwitch(view)).toBeChecked();

  mockGetSubscription.mockRejectedValue(new Error('network'));
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await act(async () => {
    mockModal.onAccountSelect!('a2');
  });

  expect(masterSwitch(view)).not.toBeChecked();
  expect(masterSwitch(view).props.disabled).toBe(true);
});
