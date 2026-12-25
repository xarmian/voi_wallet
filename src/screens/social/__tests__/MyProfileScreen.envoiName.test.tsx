import React from 'react';
import { Alert, Linking, Share } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import MyProfileScreen from '../MyProfileScreen';

const mockReload = jest.fn(async () => {});
let mockName: {
  nameInfo: { name: string } | null;
  isLoading: boolean;
  failed: boolean;
  checked: boolean;
};
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({ id: 'a', address: 'ADDR', type: 'standard' }),
  useAccountEnvoiName: () => ({ ...mockName, reload: mockReload }),
}));
jest.mock('@/services/wallet/falconAddressCopy', () => ({
  falconAddressCopyRefusal: async () => null,
}));
jest.mock('expo-clipboard', () => ({}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').NETWORK_REGISTRY[0],
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/envoi/EnvoiProfileCard', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

const NONE = 'You have not linked an Envoi name to this account yet.';
const REGISTER = 'Register at envoi.sh';
const FAILED = "Couldn't check your Envoi name.";

beforeEach(() => mockReload.mockClear());

it('says that a failed lookup could not be checked, with Retry', async () => {
  mockName = { nameInfo: null, isLoading: false, failed: true, checked: false };
  const view = await render(<MyProfileScreen />);
  expect(view.getByText(FAILED)).toBeTruthy();
  expect(view.queryByText(NONE)).toBeNull();
  expect(view.queryByText(REGISTER)).toBeNull();
  await fireEvent.press(view.getByText('Retry'));
  expect(mockReload).toHaveBeenCalledTimes(1);
});

it('claims nothing while the name is loading', async () => {
  mockName = { nameInfo: null, isLoading: true, failed: false, checked: false };
  const view = await render(<MyProfileScreen />);
  for (const text of [FAILED, NONE, REGISTER])
    expect(view.queryByText(text)).toBeNull();
});

it('looks the name up when nobody has, and claims nothing until then', async () => {
  mockName = {
    nameInfo: null,
    isLoading: false,
    failed: false,
    checked: false,
  };
  const view = await render(<MyProfileScreen />);
  for (const text of [FAILED, NONE, REGISTER])
    expect(view.queryByText(text)).toBeNull();
  expect(mockReload).toHaveBeenCalledTimes(1);
  // The lookup starts, fails and is not started again by itself.
  mockName = { nameInfo: null, isLoading: true, failed: false, checked: false };
  await view.rerender(<MyProfileScreen />);
  mockName = { nameInfo: null, isLoading: false, failed: true, checked: false };
  await view.rerender(<MyProfileScreen />);
  expect(view.getByText(FAILED)).toBeTruthy();
  expect(mockReload).toHaveBeenCalledTimes(1);
});

it('offers to register when the account has no name', async () => {
  mockName = { nameInfo: null, isLoading: false, failed: false, checked: true };
  const view = await render(<MyProfileScreen />);
  expect(view.getByText(NONE)).toBeTruthy();
  expect(view.getByText(REGISTER)).toBeTruthy();
  expect(view.queryByText(FAILED)).toBeNull();
  expect(mockReload).not.toHaveBeenCalled();
});

it('shows a known name', async () => {
  mockName = {
    nameInfo: { name: 'alice.voi' },
    isLoading: false,
    failed: false,
    checked: true,
  };
  const view = await render(<MyProfileScreen />);
  expect(view.getByText('alice.voi')).toBeTruthy();
  for (const text of [FAILED, NONE, REGISTER])
    expect(view.queryByText(text)).toBeNull();
});

describe('a tap that could not be carried out', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockName = {
      nameInfo: null,
      isLoading: false,
      failed: false,
      checked: true,
    };
  });
  afterEach(() => jest.restoreAllMocks());

  it('says when the Envoi website could not be opened', async () => {
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    const view = await render(<MyProfileScreen />);
    await fireEvent.press(view.getByText(REGISTER));
    expect(alert.mock.calls).toEqual([
      ['Error', 'Unable to open the Envoi website.'],
    ]);
  });

  it('says when sharing failed, but not when the sheet was closed', async () => {
    const share = jest.spyOn(Share, 'share').mockResolvedValueOnce({
      action: Share.dismissedAction,
      activityType: undefined,
    });
    const view = await render(<MyProfileScreen />);
    await fireEvent.press(view.getByText('Share'));
    expect(share).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();

    share.mockRejectedValueOnce(new Error('no sheet'));
    await fireEvent.press(view.getByText('Share'));
    expect(alert.mock.calls).toEqual([['Error', 'Failed to share profile']]);
  });
});
