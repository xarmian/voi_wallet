/** What the Friends screen says when the saved list couldn't be loaded. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { runWipeResets } from '@/services/wipe/gate';
import { useFriendsStore } from '@/store/friendsStore';
import FriendsScreen from '../FriendsScreen';

jest.mock('@/store/walletStore', () => ({}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(), setItem: jest.fn() },
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

const getItem = AsyncStorage.getItem as jest.Mock;
const setItem = AsyncStorage.setItem as jest.Mock;
const alert = () => (Alert.alert as jest.Mock).mock.calls.at(-1);

const LOAD_ERROR = "Couldn't load your friends.";
const DAMAGED = "Your saved friends can't be read.";
const SAVED = JSON.stringify([
  { id: 'a', address: makeAddress(4), nickname: 'Mom', addedAt: 1 },
]);

beforeEach(() => {
  runWipeResets();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  getItem.mockReset().mockResolvedValue(null);
  setItem.mockReset().mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());

const settle = () => act(async () => {});

it('a failed read offers Retry instead of saying there are no friends', async () => {
  getItem.mockRejectedValueOnce(new Error('read failed'));
  const view = await render(<FriendsScreen />);
  await settle();
  expect(view.getByText(LOAD_ERROR)).toBeTruthy();
  expect(view.queryByText('No friends yet')).toBeNull();
  expect(view.queryByText('Start New List')).toBeNull();

  await fireEvent.changeText(
    view.getByPlaceholderText('Search friends'),
    'mom'
  );
  expect(view.queryByText('No friends found')).toBeNull();
  expect(view.getByText(LOAD_ERROR)).toBeTruthy();

  getItem.mockResolvedValue(SAVED);
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  await settle();
  expect(view.getByText('“Mom”')).toBeTruthy();
  expect(view.queryByText(LOAD_ERROR)).toBeNull();
});

it('the failure stays on screen while the list is read again', async () => {
  getItem.mockRejectedValueOnce(new Error('read failed'));
  const view = await render(<FriendsScreen />);
  await settle();
  let finish: (saved: string | null) => void = () => {};
  getItem.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await act(async () => {
    void useFriendsStore.getState().initialize();
  });
  expect(view.getByText(LOAD_ERROR)).toBeTruthy();
  await act(async () => finish(null));
  expect(view.getByText('No friends yet')).toBeTruthy();
});

it('text typed before the list is loaded finds "no friends" nowhere', async () => {
  let finish: (saved: string | null) => void = () => {};
  getItem.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const view = await render(<FriendsScreen />);
  await act(async () => useFriendsStore.setState({ isLoading: false }));
  await fireEvent.changeText(
    view.getByPlaceholderText('Search friends'),
    'mom'
  );
  expect(view.queryByText('No friends found')).toBeNull();
  await act(async () => finish(null));
  expect(view.getByText('No friends found')).toBeTruthy();
});

it('a failed add does not read as a failed load', async () => {
  const view = await render(<FriendsScreen />);
  await settle();
  await act(async () =>
    useFriendsStore.setState({ lastError: 'Failed to add friend' })
  );
  expect(view.getByText('No friends yet')).toBeTruthy();
  expect(view.queryByText(LOAD_ERROR)).toBeNull();
});

describe('a damaged list', () => {
  const open = async () => {
    getItem.mockResolvedValue('{not json');
    const view = await render(<FriendsScreen />);
    await settle();
    return view;
  };

  it('says so, and starts a new list only once confirmed', async () => {
    const view = await open();
    expect(view.getByText(DAMAGED)).toBeTruthy();
    expect(getItem).toHaveBeenCalledTimes(1);
    expect(view.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(view.queryByText('No friends yet')).toBeNull();

    await fireEvent.press(view.getByText('Start New List'));
    expect(setItem).not.toHaveBeenCalled();
    const [title, text, buttons] = alert();
    expect([title, text]).toEqual([
      'Start a new list?',
      "Your saved friends can't be read and will be removed from this phone.",
    ]);
    expect(buttons).toEqual([
      expect.objectContaining({ text: 'Cancel', style: 'cancel' }),
      expect.objectContaining({ text: 'Start New List', style: 'destructive' }),
    ]);

    await act(async () => buttons[1].onPress());
    expect(setItem).toHaveBeenCalledWith('@friends/list', '[]');
    expect(view.getByText('No friends yet')).toBeTruthy();
    expect(view.queryByText(DAMAGED)).toBeNull();
  });

  it('says so when the new list could not be saved', async () => {
    const view = await open();
    await fireEvent.press(view.getByText('Start New List'));
    setItem.mockRejectedValue(new Error('SQLITE_FULL'));
    await act(async () => alert()[2][1].onPress());
    expect(alert().slice(0, 2)).toEqual([
      'Error',
      "Couldn't start a new list. Please try again.",
    ]);
    expect(view.getByText(DAMAGED)).toBeTruthy();
  });
});
