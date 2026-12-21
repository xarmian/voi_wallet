import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { useFriendsStore } from '@/store/friendsStore';
import FriendProfileScreen from '../FriendProfileScreen';

jest.mock('@react-native-async-storage/async-storage', () => ({}));
jest.mock('@/services/envoi', () => ({}));
jest.mock('@/services/network', () => ({}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
  useRoute: () => ({ params: { friendId: 'friend' } }),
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
jest.mock(
  '@/components/common/KeyboardAwareScrollView',
  () =>
    ({ children }: { children: React.ReactNode }) =>
      children
);
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassButton', () => {
  const { Pressable, Text } = require('react-native');
  return {
    GlassButton: ({
      label,
      onPress,
    }: {
      label: string;
      onPress: () => void;
    }) => (
      <Pressable accessibilityRole="button" onPress={onPress}>
        <Text>{label}</Text>
      </Pressable>
    ),
  };
});

const saved = {
  id: 'friend',
  envoiName: 'Alice.voi',
  address: algosdk.encodeAddress(new Uint8Array(32).fill(1)),
  addedAt: 1,
  isFavorite: false,
  profileLastUpdated: 1,
};
const nameAddress = algosdk.encodeAddress(new Uint8Array(32).fill(2));
const title = 'This name now points to another address';
const keepSavedAddress = jest.fn(async () => {});
const switchToNameAddress = jest.fn(async () => {});

beforeEach(() => {
  useFriendsStore.setState({
    friends: [{ ...saved, nameAddress }],
    keepSavedAddress,
    switchToNameAddress,
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('hides the notice when the friend has no pending address', async () => {
  useFriendsStore.setState({ friends: [saved] });
  const view = await render(<FriendProfileScreen />);
  expect(view.queryByText(title)).toBeNull();
  expect(view.queryByText('Keep saved address')).toBeNull();
  expect(view.queryByText('Switch to new address')).toBeNull();
});

it('shows an alert with both shortened addresses and explains which one is used', async () => {
  const view = await render(<FriendProfileScreen />);
  expect(view.getByRole('alert')).toBeTruthy();
  expect(view.getByText(title)).toBeTruthy();
  const short = (address: string) =>
    `${address.slice(0, 6)}...${address.slice(-4)}`;
  expect(
    view.getByText(
      `Alice.voi now points to ${short(nameAddress)}. Chats, payments and groups still use the saved address, ${short(saved.address)}. Switch only if you know the new address is your friend's.`
    )
  ).toBeTruthy();
});

it('keeps the saved address for the displayed name', async () => {
  const view = await render(<FriendProfileScreen />);
  await fireEvent.press(view.getByText('Keep saved address'));
  expect(keepSavedAddress).toHaveBeenCalledWith(saved.id, nameAddress);
  expect(switchToNameAddress).not.toHaveBeenCalled();
});

it('switches only after confirmation showing the full new address', async () => {
  const view = await render(<FriendProfileScreen />);
  await fireEvent.press(view.getByText('Switch to new address'));
  expect(switchToNameAddress).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    'Switch address?',
    `Chats, payments and groups will use ${nameAddress} for Alice.voi from now on.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Switch', onPress: expect.any(Function) },
    ]
  );
  const buttons = jest.mocked(Alert.alert).mock.calls[0][2];
  await buttons?.find((button) => button.text === 'Switch')?.onPress?.();
  expect(switchToNameAddress).toHaveBeenCalledWith(saved.id, nameAddress);
});
