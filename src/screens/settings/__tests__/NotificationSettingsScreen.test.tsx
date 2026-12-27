// TASK-565: when notifications are off for the app in device settings and the
// app can no longer ask, the screen says so and opens the device settings. A
// return to the app re-reads the permission, so turning it on there clears the
// notice.
//
// TASK-603: the master switch reflects the stored subscription as well as the
// permission. Disable writes an "off" row rather than deleting it, so the next
// launch's insert-if-absent pass cannot re-subscribe the account.
//
// An account can read messages when its own key is on this device, or when the
// key that signs for it on the messaging network is. The note and the switch
// follow both. The default follows only the first: for an account that reads
// them through another key, messages are the user's to turn on.

import React from 'react';
import { Alert, AppState, AppStateStatus, Linking } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import NotificationSettingsScreen from '../NotificationSettingsScreen';
import { AccountType } from '@/types/wallet';

const NOTICE = 'Notifications are off for Voi Wallet in your device settings.';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
  useIsFocused: () => true,
}));
// The real custody check runs, over a fake secret store: only a REKEYED
// record reads it.
const mockProbeSecret = jest.fn<Promise<boolean>, [string]>();
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    probeSecretPresenceStrict: (id: string) => mockProbeSecret(id),
  },
}));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
// What signs for the account it is asked about; its own tests cover how that
// is found.
const MOCK_MISSING = {
  status: 'loaded',
  isLedgerBacked: false,
  isPostQuantumUnavailable: false,
  canUseMessaging: false,
};
const MOCK_HELD = { ...MOCK_MISSING, canUseMessaging: true };
let mockSigner: typeof MOCK_MISSING;
const mockAskedSigner = jest.fn();
jest.mock('@/screens/social/useMessagingSigner', () => ({
  useMessagingSigner: (account: { address: string } | null) => {
    mockAskedSigner(account?.address);
    return account ? mockSigner : { ...mockSigner, status: 'loading' };
  },
}));
const mockRemoveStale = jest.fn(async () => {});
const mockGetPermissionState = jest.fn();
const mockGetSubscription = jest.fn();
const mockDisableAccount = jest.fn();
const mockUnsubscribeAccount = jest.fn();
const mockSubscribeAccount = jest.fn();
const mockUpdatePreferences = jest.fn();
const mockRegisterPushToken = jest.fn();
jest.mock('@/services/notifications', () => {
  const types = jest.requireActual('@/services/notifications/types');
  return {
    ...types,
    notificationService: {
      getDeviceId: () => 'device',
      removeStaleSubscriptions: () => mockRemoveStale(),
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
      registerPushToken: () => mockRegisterPushToken(),
    },
  };
});
jest.mock('@/services/supabase', () => ({ isSupabaseConfigured: () => true }));
const mockAccount = { id: 'a1', address: 'ADDR1', type: 'standard' };
const mockAccountB = { id: 'a2', address: 'ADDR2', type: 'standard' };
let mockActiveAccount: { id: string; address: string; type: string } =
  mockAccount;
const mockAccountListeners = new Set<() => void>();
jest.mock('@/store/walletStore', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const subscribe = (listener: () => void) => {
    mockAccountListeners.add(listener);
    return () => mockAccountListeners.delete(listener);
  };
  return {
    useActiveAccount: () =>
      React.useSyncExternalStore(subscribe, () => mockActiveAccount),
    useAccounts: () => [mockActiveAccount, mockAccountB],
  };
});

const selectAccount = (accountId: 'a1' | 'a2') =>
  act(async () => {
    mockActiveAccount = accountId === 'a1' ? mockAccount : mockAccountB;
    mockAccountListeners.forEach((listener) => listener());
  });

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
jest.mock('@/components/account/AccountListModal', () => () => null);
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
  mockSigner = MOCK_MISSING;
  mockGetSubscription.mockResolvedValue({ state: 'absent' });
  mockDisableAccount.mockResolvedValue(true);
  mockUnsubscribeAccount.mockResolvedValue(true);
  mockSubscribeAccount.mockResolvedValue(true);
  mockUpdatePreferences.mockResolvedValue(true);
  mockRegisterPushToken.mockResolvedValue('push-token');
  mockProbeSecret.mockResolvedValue(false);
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

it('says when the device settings could not be opened', async () => {
  mockGetPermissionState.mockResolvedValue({
    status: 'denied',
    canAskAgain: false,
  });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(Linking.openSettings).mockRejectedValue(new Error('no'));
  const view = await mount();
  await fireEvent.press(view.getByRole('button', { name: 'Open Settings' }));
  expect(alert.mock.calls).toEqual([
    ['Error', 'Unable to open your device settings.'],
  ]);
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

it.each([
  ['granted', 'Error', 'Failed to enable notifications. Please try again.'],
  [
    'denied',
    'Permission Required',
    'Please enable notifications in your device settings to receive push notifications.',
  ],
] as const)(
  'an Enable that gets no push token with permission %s says %s',
  async (status, ...expected) => {
    mockGetPermissionState.mockResolvedValue({ status, canAskAgain: true });
    mockRegisterPushToken.mockResolvedValue(null);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await mount();
    await fireEvent(masterSwitch(view), 'valueChange', true);
    await act(async () => {});
    expect(alert.mock.calls).toEqual([[...expected]]);
    expect(mockSubscribeAccount).not.toHaveBeenCalled();
  }
);

it('ignores an older load that resolves after a newer one', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  const view = await mount();
  expect(masterSwitch(view)).toBeChecked();

  // Switch to B (slow, would say on), then straight back to A (says off).
  const slowB = deferred<unknown>();
  const fastA = deferred<unknown>();
  mockGetSubscription.mockImplementation((address: string) =>
    address === 'ADDR2' ? slowB.promise : fastA.promise
  );
  await selectAccount('a2');
  await selectAccount('a1');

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

it('says that the account could not be checked, and Retry checks it again', async () => {
  const UNCHECKED =
    "Couldn't check whether notifications are on for this account.";
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValueOnce({ state: 'error' });
  const view = await mount();
  expect(view.getByText(UNCHECKED)).toBeTruthy();
  expect(masterSwitch(view).props.disabled).toBe(true);

  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  await act(async () => {});
  expect(view.queryByText(UNCHECKED)).toBeNull();
  expect(masterSwitch(view)).toBeChecked();
  expect(masterSwitch(view).props.disabled).toBe(false);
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
  await selectAccount('a2');

  expect(masterSwitch(view)).not.toBeChecked();
  expect(masterSwitch(view).props.disabled).toBe(true);
});

// --- Message notifications follow the keys that can read messages ---------

const messagesSwitch = (view: Awaited<ReturnType<typeof mount>>) =>
  view.getAllByRole('switch')[1];

const NO_KEY_NOTE =
  "The key that signs for this account isn't in this wallet, so its messages can't be read here.";
const NO_MESSAGING_NOTE = "Messaging isn't available for this account";

const givenAccountOfType = (type: AccountType) => {
  mockActiveAccount = { id: 'x1', address: 'ADDRX', type };
};

/** Press Enable from no stored row; returns the preferences it stored. */
const enableFromAbsent = async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();
  await fireEvent(masterSwitch(view), 'valueChange', true);
  await act(async () => {});
  expect(mockSubscribeAccount).toHaveBeenCalledTimes(1);
  return mockSubscribeAccount.mock.calls[0][1] as { messages: boolean };
};

it.each([
  [AccountType.STANDARD, true],
  [AccountType.WATCH, false],
  [AccountType.LEDGER, false],
  [AccountType.REMOTE_SIGNER, false],
  [AccountType.FALCON, true],
])('Enable on a %s account stores messages %s', async (type, messages) => {
  givenAccountOfType(type);

  expect((await enableFromAbsent()).messages).toBe(messages);
});

it.each([
  ['is on this device', async () => true, true],
  ['is not on this device', async () => false, false],
  [
    'cannot be checked',
    async () => {
      throw new Error('store');
    },
    false,
  ],
])(
  'Enable on a rekeyed account whose own key %s',
  async (_case, probe, messages) => {
    givenAccountOfType(AccountType.REKEYED);
    mockProbeSecret.mockImplementation(probe);

    expect((await enableFromAbsent()).messages).toBe(messages);
  }
);

it('Enable reads the key when pressed, not when the screen opened', async () => {
  givenAccountOfType(AccountType.REKEYED);
  mockProbeSecret.mockResolvedValue(true);
  mockGetPermissionState.mockResolvedValue(GRANTED);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();

  mockProbeSecret.mockResolvedValue(false);
  await fireEvent(masterSwitch(view), 'valueChange', true);
  await act(async () => {});

  expect(mockSubscribeAccount).toHaveBeenCalledWith(
    'ADDRX',
    expect.objectContaining({ messages: false })
  );
});

it('Enable does not check the key when it keeps the stored choices', async () => {
  givenAccountOfType(AccountType.REKEYED);
  mockGetPermissionState.mockResolvedValue({
    status: 'denied',
    canAskAgain: true,
  });
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();
  mockProbeSecret.mockClear();

  await fireEvent(masterSwitch(view), 'valueChange', true);
  await act(async () => {});

  expect(mockSubscribeAccount).toHaveBeenCalledWith('ADDRX', ON_PREFS);
  expect(mockProbeSecret).not.toHaveBeenCalled();
});

const LEDGER_SIGNS = { ...MOCK_MISSING, isLedgerBacked: true };
const NO_POST_QUANTUM = { ...MOCK_MISSING, isPostQuantumUnavailable: true };
const UNANSWERED = { ...MOCK_MISSING, status: 'loading' };
const UNREADABLE = { ...MOCK_MISSING, status: 'error' };

it.each([
  [AccountType.WATCH, 'no key here', MOCK_MISSING, NO_KEY_NOTE],
  [AccountType.WATCH, 'a key here', MOCK_HELD, null],
  [AccountType.WATCH, 'a Ledger', LEDGER_SIGNS, NO_MESSAGING_NOTE],
  [AccountType.WATCH, 'a signer not known yet', UNANSWERED, null],
  [AccountType.WATCH, 'a signer that cannot be read', UNREADABLE, null],
  [AccountType.LEDGER, 'itself', LEDGER_SIGNS, NO_MESSAGING_NOTE],
  [AccountType.LEDGER, 'a key here', MOCK_HELD, null],
  [AccountType.REMOTE_SIGNER, 'no key here', MOCK_MISSING, NO_KEY_NOTE],
  [AccountType.FALCON, 'its key', MOCK_HELD, null],
  [
    AccountType.FALCON,
    'a key this device cannot use',
    NO_POST_QUANTUM,
    NO_MESSAGING_NOTE,
  ],
  [AccountType.REKEYED, 'no key here', MOCK_MISSING, NO_KEY_NOTE],
  [AccountType.REKEYED, 'a key here', MOCK_HELD, null],
  [AccountType.STANDARD, 'its key', MOCK_HELD, null],
])(
  'the Messages note for a %s account signed for by %s',
  async (type, _signer, signer, note) => {
    givenAccountOfType(type);
    mockSigner = signer;
    mockGetPermissionState.mockResolvedValue(GRANTED);
    mockGetSubscription.mockResolvedValue({
      state: 'present',
      preferences: { ...ON_PREFS, messages: false },
    });
    const view = await mount();

    for (const text of [NO_KEY_NOTE, NO_MESSAGING_NOTE]) {
      if (text === note) expect(view.getByText(text)).toBeTruthy();
      else expect(view.queryByText(text)).toBeNull();
    }
    // Messages can be turned on exactly when some key here reads them.
    expect(messagesSwitch(view).props.disabled).toBe(signer !== MOCK_HELD);
  }
);

it('asks what signs only for an account whose own key is not here', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  await mount();
  expect(mockAskedSigner).toHaveBeenCalled();
  expect(mockAskedSigner).not.toHaveBeenCalledWith('ADDR1');
});

it('a watch account rekeyed to a key here can turn messages on, and Enable leaves them off', async () => {
  givenAccountOfType(AccountType.WATCH);
  mockSigner = MOCK_HELD;
  expect((await enableFromAbsent()).messages).toBe(false);
});

it('shows no Messages note until the key check answers', async () => {
  givenAccountOfType(AccountType.REKEYED);
  const probe = deferred<boolean>();
  mockProbeSecret.mockReturnValue(probe.promise);
  mockGetPermissionState.mockResolvedValue(GRANTED);
  const view = await mount();
  expect(view.getByText('New Messages')).toBeTruthy();
  expect(view.queryByText(NO_KEY_NOTE)).toBeNull();

  await act(async () => {
    probe.resolve(false);
  });

  expect(view.getByText(NO_KEY_NOTE)).toBeTruthy();
});

it.each([
  [AccountType.REMOTE_SIGNER, false, true],
  [AccountType.REMOTE_SIGNER, true, false],
  [AccountType.WATCH, false, true],
  [AccountType.WATCH, true, false],
  [AccountType.STANDARD, false, false],
  [AccountType.STANDARD, true, false],
])(
  'the New Messages switch of a %s account stored as %s has disabled %s',
  async (type, messages, disabled) => {
    givenAccountOfType(type);
    mockGetPermissionState.mockResolvedValue(GRANTED);
    mockGetSubscription.mockResolvedValue({
      state: 'present',
      preferences: { ...ON_PREFS, messages },
    });
    const view = await mount();

    expect(messagesSwitch(view).props.disabled).toBe(disabled);
  }
);

it('New Messages cannot be turned on until the key check answers', async () => {
  givenAccountOfType(AccountType.REKEYED);
  const probe = deferred<boolean>();
  mockProbeSecret.mockReturnValue(probe.promise);
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: { ...ON_PREFS, messages: false },
  });
  const view = await mount();
  expect(messagesSwitch(view).props.disabled).toBe(true);

  await act(async () => {
    probe.resolve(true);
  });

  expect(messagesSwitch(view).props.disabled).toBe(false);
});

it.each([
  [AccountType.FALCON, true, MOCK_HELD],
  [AccountType.WATCH, false, MOCK_MISSING],
  [AccountType.WATCH, false, MOCK_HELD],
  [AccountType.STANDARD, true, MOCK_HELD],
])(
  'with no stored row, New Messages of a %s account shows %s',
  async (type, on, signer) => {
    givenAccountOfType(type);
    mockSigner = signer;
    mockGetPermissionState.mockResolvedValue(GRANTED);
    const view = await mount();

    expect(messagesSwitch(view).props.value).toBe(on);
    expect(messagesSwitch(view).props.disabled).toBe(true);
  }
);

it('a stored message choice can be turned off, then not on again, by an account that cannot read messages', async () => {
  givenAccountOfType(AccountType.REMOTE_SIGNER);
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  const view = await mount();

  await fireEvent(messagesSwitch(view), 'valueChange', false);
  await act(async () => {});

  expect(mockUpdatePreferences).toHaveBeenCalledWith('ADDRX', {
    messages: false,
  });
  expect(messagesSwitch(view).props.disabled).toBe(true);
});

// --- The active account changes ------------------------------------------

// Differs from ON_PREFS, OFF_PREFS and the defaults in flags and minimum.
const B_PREFS = {
  ...ON_PREFS,
  blockRewards: true,
  arc200Transfers: false,
  minVoiAmount: 7_000_000,
};

/** Grant the permission and give ADDR1 and ADDR2 their own stored rows. */
const givenRows = (rows: { ADDR1: unknown; ADDR2: unknown }) => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockImplementation(async (address: string) => ({
    state: 'present',
    preferences: rows[address as keyof typeof rows],
  }));
};

it('writes to the active account after the account on screen is deleted', async () => {
  givenRows({ ADDR1: OFF_PREFS, ADDR2: OFF_PREFS });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();
  expect(masterSwitch(view)).not.toBeChecked();

  await selectAccount('a2');
  expect(masterSwitch(view)).not.toBeChecked();
  await fireEvent(masterSwitch(view), 'valueChange', true);
  await act(async () => {});

  expect(mockSubscribeAccount).toHaveBeenCalledTimes(1);
  expect(mockSubscribeAccount).toHaveBeenCalledWith('ADDR2', expect.anything());
});

/** The master switch, each type's switch, and the minimum VOI amount. */
const shownSettings = (view: Awaited<ReturnType<typeof mount>>) => ({
  switches: view.getAllByRole('switch').map((s) => s.props.value),
  minVoi: view.getByDisplayValue(/^\d+$/).props.value,
});

// Switch order: master, messages, VOI, block rewards, ARC-200, NFT, outgoing.
const B_SHOWN = {
  switches: [true, true, true, true, false, true, false],
  minVoi: '7',
};

/** Enable on ADDR1, select ADDR2, then let the Enable finish. */
const enableThenSelectB = async () => {
  givenRows({ ADDR1: OFF_PREFS, ADDR2: B_PREFS });
  const token = deferred<string>();
  mockRegisterPushToken.mockReturnValue(token.promise);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();

  await fireEvent(masterSwitch(view), 'valueChange', true);
  expect(mockRegisterPushToken).toHaveBeenCalledTimes(1);
  await selectAccount('a2');
  expect(shownSettings(view)).toEqual(B_SHOWN);
  await act(async () => {
    token.resolve('push-token');
  });
  return { view, alert };
};

it('an Enable that finishes after another account is selected leaves that account on screen as stored', async () => {
  const { view, alert } = await enableThenSelectB();

  expect(mockSubscribeAccount).toHaveBeenCalledTimes(1);
  expect(mockSubscribeAccount).toHaveBeenCalledWith(
    'ADDR1',
    expect.objectContaining({ minVoiAmount: OFF_PREFS.minVoiAmount })
  );
  expect(shownSettings(view)).toEqual(B_SHOWN);
  expect(alert).not.toHaveBeenCalled();
});

it('a Disable that finishes after another account is selected leaves that account on screen as stored', async () => {
  givenRows({ ADDR1: ON_PREFS, ADDR2: B_PREFS });
  const disable = deferred<boolean>();
  mockDisableAccount.mockReturnValue(disable.promise);
  confirmDestructiveAlerts();
  const view = await mount();

  await fireEvent(masterSwitch(view), 'valueChange', false);
  await act(async () => {});
  expect(mockDisableAccount).toHaveBeenCalledWith('ADDR1', ON_PREFS);
  await selectAccount('a2');
  await act(async () => {
    disable.resolve(true);
  });

  expect(masterSwitch(view)).toBeChecked();
  expect(shownSettings(view)).toEqual(B_SHOWN);
});

it("a Disable after another account's Enable finished stores the selected account's own preferences", async () => {
  const { view } = await enableThenSelectB();
  confirmDestructiveAlerts();

  await fireEvent(masterSwitch(view), 'valueChange', false);
  await act(async () => {});

  expect(mockDisableAccount).toHaveBeenCalledTimes(1);
  expect(mockDisableAccount).toHaveBeenCalledWith('ADDR2', B_PREFS);
});

it('an Enable that finishes after its account was left and reselected ends on', async () => {
  givenRows({ ADDR1: OFF_PREFS, ADDR2: B_PREFS });
  const token = deferred<string>();
  mockRegisterPushToken.mockReturnValue(token.promise);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();

  await fireEvent(masterSwitch(view), 'valueChange', true);
  await selectAccount('a2');
  await selectAccount('a1');
  expect(masterSwitch(view)).not.toBeChecked();

  givenRows({
    ADDR1: { ...ON_PREFS, minVoiAmount: OFF_PREFS.minVoiAmount },
    ADDR2: B_PREFS,
  });
  await act(async () => {
    token.resolve('push-token');
  });

  expect(masterSwitch(view)).toBeChecked();
  expect(alert).toHaveBeenCalledWith(
    'Success',
    'Push notifications have been enabled for this account'
  );
});

it('a preference write that fails after another account is selected reports it and leaves that account on screen as stored', async () => {
  givenRows({ ADDR1: ON_PREFS, ADDR2: B_PREFS });
  const write = deferred<boolean>();
  mockUpdatePreferences.mockReturnValue(write.promise);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await mount();

  // As above: the host switch's onChange leaves the write in flight.
  await act(async () => {
    nftSwitch(view).props.onChange({ nativeEvent: { value: false } });
  });
  expect(mockUpdatePreferences).toHaveBeenCalledTimes(1);
  await selectAccount('a2');
  await act(async () => {
    write.resolve(false);
  });

  expect(shownSettings(view)).toEqual(B_SHOWN);
  expect(alert).toHaveBeenCalledWith(
    'Error',
    "Couldn't save notification setting. Please try again."
  );
});

it('an Enable that fails after another account is selected reports it and leaves that account on screen as stored', async () => {
  mockSubscribeAccount.mockResolvedValue(false);
  const { view, alert } = await enableThenSelectB();

  expect(mockSubscribeAccount).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith(
    'Error',
    'Failed to enable notifications. Please try again.'
  );
  expect(shownSettings(view)).toEqual(B_SHOWN);
});

it.each(['messages', 'enable', 'disable', 'other'] as const)(
  'refreshes group subscriptions only after a relevant save (%s)',
  async (setting) => {
    mockGetPermissionState.mockResolvedValue(GRANTED);
    mockGetSubscription.mockResolvedValue({
      state: 'present',
      preferences: setting === 'enable' ? OFF_PREFS : ON_PREFS,
    });
    const view = await mount();
    confirmDestructiveAlerts();
    const save =
      setting === 'enable'
        ? mockSubscribeAccount
        : setting === 'disable'
          ? mockDisableAccount
          : mockUpdatePreferences;
    const control =
      setting === 'messages'
        ? messagesSwitch
        : setting === 'other'
          ? nftSwitch
          : masterSwitch;
    const result = deferred<boolean>();
    save.mockReturnValueOnce(result.promise);
    await act(async () => {
      control(view).props.onChange({
        nativeEvent: { value: setting === 'enable' },
      });
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(mockRemoveStale).not.toHaveBeenCalled();
    await act(async () => result.resolve(true));
    expect(mockRemoveStale).toHaveBeenCalledTimes(setting === 'other' ? 0 : 1);
  }
);

it('does not refresh groups when a Messages save fails', async () => {
  mockGetPermissionState.mockResolvedValue(GRANTED);
  mockGetSubscription.mockResolvedValue({
    state: 'present',
    preferences: ON_PREFS,
  });
  mockUpdatePreferences.mockResolvedValueOnce(false);
  const view = await mount();
  await fireEvent(messagesSwitch(view), 'valueChange', false);
  await act(async () => {});
  expect(mockUpdatePreferences).toHaveBeenCalledWith('ADDR1', {
    messages: false,
  });
  expect(mockRemoveStale).not.toHaveBeenCalled();
});
