import React from 'react';

import { fireEvent, render, waitFor } from '@testing-library/react-native';
import algosdk from 'algosdk';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { runWipeResets } from '@/services/wipe/gate';
import { useFriendsStore } from '@/store/friendsStore';
import FriendProfileScreen from '../FriendProfileScreen';

jest.mock('@react-native-async-storage/async-storage', () => ({
  setItem: jest.fn(),
  getItem: jest.fn(async () => null),
}));
const mockToast = jest.fn();
jest.mock('@/utils/outcomeToast', () => ({
  showOutcomeToast: (params: unknown) => mockToast(params),
}));
jest.mock('@/services/envoi', () => ({}));
jest.mock('@/services/network', () => ({}));
let mockNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig(mockNetwork),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
const mockNavigate = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    goBack: jest.fn(),
    getParent: () => ({ navigate: mockNavigate }),
  }),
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
const mockProfile = jest.fn();
jest.mock('@/components/envoi/EnvoiProfileCard', () => (props: unknown) => {
  mockProfile(props);
  return null;
});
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

beforeEach(() => {
  mockNetwork = 'voi-mainnet';
  useFriendsStore.setState({ friends: [saved], isInitialized: true });
});
it.each(['blur', 'submitEditing'])('saves a nickname on %s', async (event) => {
  const view = await render(<FriendProfileScreen />);
  const input = view.getByLabelText('Your nickname');
  await fireEvent.changeText(input, '  Mom ');
  await fireEvent(input, event);
  expect(useFriendsStore.getState().friends[0].nickname).toBe('Mom');
});
it('saves a typed nickname when the screen closes without a blur', async () => {
  const view = await render(<FriendProfileScreen />);
  await fireEvent.changeText(view.getByLabelText('Your nickname'), 'Mom');
  await view.unmount();
  await waitFor(() =>
    expect(useFriendsStore.getState().friends[0].nickname).toBe('Mom')
  );
});
it('drops an invalid draft when the screen closes', async () => {
  const view = await render(<FriendProfileScreen />);
  await fireEvent.changeText(view.getByLabelText('Your nickname'), 'bob.voi');
  await view.unmount();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(useFriendsStore.getState().friends[0].nickname).toBeUndefined();
});
it('reports invalid nicknames inline without saving', async () => {
  const view = await render(<FriendProfileScreen />);
  const input = view.getByLabelText('Your nickname');
  await fireEvent.changeText(input, 'bob.voi');
  await fireEvent(input, 'blur');
  expect(view.getByText(/Nicknames can't end/)).toBeTruthy();
  expect(useFriendsStore.getState().friends[0].nickname).toBeUndefined();
});
it.each([undefined, 'moved'])(
  'sends only the verified name when the address change is %s',
  async (dismissedNameAddress) => {
    useFriendsStore.setState({
      friends: [{ ...saved, nickname: 'Mom', dismissedNameAddress }],
    });
    const view = await render(<FriendProfileScreen />);
    await fireEvent.press(view.getByText('Send'));
    expect(mockNavigate).toHaveBeenCalledWith('Home', {
      screen: 'Send',
      params: {
        recipient: saved.address,
        networkId: 'voi-mainnet',
        label: dismissedNameAddress ? undefined : saved.envoiName,
      },
    });
  }
);

it('hides messaging and moved Envoi names and sends the NFD name on Algorand', async () => {
  useFriendsStore.setState({
    friends: [
      {
        ...saved,
        nameAddress: 'other',
        networkNames: {
          'algorand-mainnet': { name: 'alice.algo', checkedAt: 1 },
        },
      },
    ],
  });
  const view = await render(<FriendProfileScreen />);
  expect(view.getByText('Message')).toBeTruthy();
  mockNetwork = 'algorand-mainnet';
  await view.rerender(<FriendProfileScreen />);
  expect(view.queryByText('Message')).toBeNull();
  expect(view.queryByText(/now points/)).toBeNull();
  expect(view.queryByText(/Envoi|Alice.voi/)).toBeNull();
  expect(mockProfile).toHaveBeenLastCalledWith(
    expect.objectContaining({ lookupAvatar: false })
  );
  expect(view.getByText('NFD name')).toBeTruthy();
  expect(view.getByText('alice.algo')).toBeTruthy();
  await fireEvent.press(view.getByText('Send'));
  expect(mockNavigate).toHaveBeenCalledWith('Home', {
    screen: 'Send',
    params: {
      recipient: saved.address,
      label: 'alice.algo',
      networkId: 'algorand-mainnet',
    },
  });
});

describe('text typed before leaving that could not be saved', () => {
  const setItem = AsyncStorage.setItem as jest.Mock;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  beforeEach(() => {
    mockToast.mockClear();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    setItem.mockRejectedValue(new Error('disk full'));
  });
  afterEach(() => {
    setItem.mockReset();
    jest.restoreAllMocks();
  });
  const fields = [
    ['Your nickname', 'Mom', "Couldn't save the nickname"],
    ['Notes', 'Met in Lisbon', "Couldn't save your notes"],
  ] as const;
  const type = async (field: string, text: string) => {
    const view = await render(<FriendProfileScreen />);
    const input =
      field === 'Notes'
        ? view.getByPlaceholderText('Add details about this friend')
        : view.getByLabelText(field);
    await fireEvent.changeText(input, text);
    return view;
  };

  it.each(fields)('%s says so', async (field, text, message) => {
    const view = await type(field, text);
    await view.unmount();
    await settle();
    expect(mockToast.mock.calls).toEqual([
      [expect.objectContaining({ type: 'error', text1: message })],
    ]);
  });

  it.each(fields)(
    '%s says nothing for a friend who was removed',
    async (field, text) => {
      const view = await type(field, text);
      useFriendsStore.setState({ friends: [] });
      await view.unmount();
      await settle();
      expect(mockToast).not.toHaveBeenCalled();
    }
  );

  it.each(fields)('%s says nothing after a wipe', async (field, text) => {
    const view = await type(field, text);
    runWipeResets();
    (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(
      new Error('read failed')
    );
    await view.unmount();
    await settle();
    expect(mockToast).not.toHaveBeenCalled();
  });
});
