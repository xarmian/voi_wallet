/**
 * The found-accounts notice on the first onboarding screen. A device with no
 * wallet accounts can still hold keys the boot reconcile quarantined; the
 * notice says so before setup, offers no review (that needs an unlocked
 * wallet), and reads no key. Real storage, wallet service and reconcile over
 * the in-memory platform.
 */
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

jest.mock('@/platform', () =>
  require('@/services/secure/__tests__/fixtures/task478Platform').createTask478Platform()
);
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
jest.mock('@react-navigation/native', () =>
  require('@/__tests__/fixtures/navigationFocus').createNavigationFocusMock()
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));
jest.mock('@/components/common/NFTBackground', () => {
  const { View } = require('react-native');
  return { NFTBackground: ({ children }: never) => <View>{children}</View> };
});
jest.mock('react-native-reanimated', () => {
  const actual = jest.requireActual('react-native-reanimated/mock');
  return { ...actual, __esModule: true, default: actual.default ?? actual };
});

import OnboardingScreen from '../OnboardingScreen';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  PIN,
  SEEN_KEY,
  boot,
  mockPlatform,
  resetAll,
  spyDecryptors,
  unlock,
  writeUnboundKey,
} from '@/services/secure/__tests__/fixtures/task478Helpers';

const BODY =
  "Keys for accounts that aren't in your list were found on this device. Set up your wallet first, then you can restore them from Home.";

/**
 * A device with a PIN and no wallet accounts, holding two quarantined keys: one
 * wrapped under the PIN and one device-key envelope. The vault is left locked,
 * as it is on onboarding.
 */
async function emptyDeviceWithTwoFoundKeys() {
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  const v2 = await writeUnboundKey('orphan-v2');
  await AccountSecureStorage.migrateAccountToV2(v2.id, PIN, 'pin');
  await writeUnboundKey('orphan-a');
  await boot();
}

const renderOnboarding = async () => {
  const navigation = { navigate: jest.fn() };
  const screen = await render(
    <OnboardingScreen navigation={navigation as never} />
  );
  return { navigation, screen };
};

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
});

describe('OnboardingScreen found-accounts notice', () => {
  it('announces found keys with no Review button and reads no key', async () => {
    await emptyDeviceWithTwoFoundKeys();
    expect(await MultiAccountWalletService.getAllAccounts()).toEqual([]);
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    const reads = spyDecryptors();

    const { screen } = await renderOnboarding();

    expect(
      await screen.findByText('2 accounts found on this device')
    ).toBeTruthy();
    expect(screen.getByText(BODY)).toBeTruthy();
    expect(screen.queryByText('Review')).toBeNull();
    expect(screen.getByText('Not now')).toBeTruthy();
    expect(screen.getByText('Create New Account')).toBeTruthy();
    expect(reads.total()).toBe(0);
  });

  it('shows nothing when no key was found', async () => {
    const { screen } = await renderOnboarding();
    await settle();
    expect(screen.queryByText(/found on this device/)).toBeNull();
    expect(screen.getByText('Create New Account')).toBeTruthy();
  });

  type Screen = Awaited<ReturnType<typeof renderOnboarding>>['screen'];
  it.each([
    ['Not now', (screen: Screen) => screen.getByText('Not now')],
    [
      'the close button',
      (screen: Screen) => screen.getByTestId('found-accounts-dismiss'),
    ],
  ])(
    '%s hides the notice for this visit and records nothing as seen',
    async (_label, button) => {
      await emptyDeviceWithTwoFoundKeys();
      const first = await renderOnboarding();
      await first.screen.findByText('2 accounts found on this device');

      await act(async () => {
        fireEvent.press(button(first.screen));
      });
      await waitFor(() =>
        expect(
          first.screen.queryByText('2 accounts found on this device')
        ).toBeNull()
      );
      expect(first.navigation.navigate).not.toHaveBeenCalled();
      await settle();
      expect(mockPlatform.__kv.get(SEEN_KEY)).toBeUndefined();
      expect(await AccountSecureStorage.readFoundNoticeSeen()).toEqual([]);

      // The next visit announces it again.
      await first.screen.unmount();
      const next = await renderOnboarding();
      expect(
        await next.screen.findByText('2 accounts found on this device')
      ).toBeTruthy();
    }
  );
});
