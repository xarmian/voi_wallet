import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { useFriendsStore } from '@/store/friendsStore';
import FriendsScreen from '../FriendsScreen';

let mockNetwork = 'voi-mainnet';
let mockMessaging = false;
const mockNavigate = jest.fn();
jest.mock('@/store/walletStore', () => ({}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig(mockNetwork),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => mockMessaging,
}));
jest.mock('@react-native-async-storage/async-storage', () => ({}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock(
  '@/components/common/UniversalHeader',
  () =>
    ({ rightAction }: { rightAction: React.ReactNode }) =>
      rightAction
);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

it('switches the list, search and profile controls without looking up names until a pull', async () => {
  const refreshAllProfiles = jest.fn(async () => {});
  const address = makeAddress(4);
  const alice = {
    id: 'alice',
    address,
    nickname: 'Mom',
    envoiName: 'alice.voi',
    addedAt: 1,
    profileLastUpdated: 1,
    isFavorite: false,
    networkNames: { 'algorand-mainnet': { name: 'alice.algo', checkedAt: 1 } },
  };
  useFriendsStore.setState({
    friends: [alice],
    isInitialized: true,
    refreshAllProfiles,
  });
  const view = await render(<FriendsScreen />);
  expect(view.getByLabelText('My profile')).toBeTruthy();
  expect(view.getByText(/alice\.voi/)).toBeTruthy();
  expect(view.getByText('“Mom”')).toBeTruthy();
  mockNetwork = 'algorand-mainnet';
  await view.rerender(<FriendsScreen />);
  expect(view.queryByLabelText('My profile')).toBeNull();
  // The header keeps the button's space so the title does not move.
  expect(view.getByTestId('profile-placeholder')).toBeTruthy();
  expect(view.getByText(/alice\.algo/)).toBeTruthy();
  expect(view.queryByText(/alice\.voi/)).toBeNull();
  expect(view.getByText('“Mom”')).toBeTruthy();
  expect(refreshAllProfiles).not.toHaveBeenCalled();
  const [scrollHost] = view.container.queryAll(
    (node) => typeof node.props.refreshControl?.props?.onRefresh === 'function'
  );
  await act(async () => {
    await scrollHost.props.refreshControl.props.onRefresh();
  });
  expect(refreshAllProfiles).toHaveBeenCalledWith('algorand-mainnet');
  const input = view.getByPlaceholderText('Search friends');
  await fireEvent.changeText(input, 'alice.voi');
  expect(view.queryByText('“Mom”')).toBeNull();
  expect(view.getByLabelText('Search NFD for alice.voi')).toBeTruthy();
  await fireEvent.changeText(input, 'alice.algo');
  expect(view.getByText('“Mom”')).toBeTruthy();
  await fireEvent.changeText(input, '');
  await act(async () => {
    useFriendsStore.setState({ friends: [] });
  });
  expect(view.getByText('Add friends by NFD name or address.')).toBeTruthy();
});

it('opens the message threads from the header only where messaging is available', async () => {
  mockNetwork = 'voi-mainnet';
  mockMessaging = true;
  const view = await render(<FriendsScreen />);
  await fireEvent.press(view.getByRole('button', { name: 'Messages' }));
  expect(mockNavigate).toHaveBeenCalledWith('MessagesInbox');

  mockMessaging = false;
  await view.rerender(<FriendsScreen />);
  expect(view.queryByLabelText('Messages')).toBeNull();

  mockMessaging = true;
  mockNetwork = 'algorand-mainnet';
  await view.rerender(<FriendsScreen />);
  expect(view.queryByLabelText('Messages')).toBeNull();
});
