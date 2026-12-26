import React from 'react';

import { act, fireEvent, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';

import type { GroupRow } from '@/store/groupsStore';
import AccountRecipientModal from '../AccountRecipientModal';

import { useFriendsStore } from '@/store/friendsStore';
let mockNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
jest.mock('@react-native-async-storage/async-storage', () => ({}));
const mockSession: number | null = 1;
jest.mock('@/screens/social/useMessagingSession', () => ({
  useMessagingSession: () => mockSession,
}));
const mockWindowWidth = 375;
const mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: mockWindowWidth,
    height: 812,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

const mockState = {
  groups: {} as Record<string, Partial<GroupRow>>,
  isLoading: false,
  refresh: jest.fn(async () => {}),
};
jest.mock('@/store/groupsStore', () => ({
  useGroupsStore: Object.assign(
    (select: (state: typeof mockState) => unknown) => select(mockState),
    { getState: () => mockState }
  ),
  // The store's own hook: the active account's rows, hidden or not.
  useGroupRows: (hidden = false) =>
    Object.values(mockState.groups).filter(
      (row) => (row.hidden ?? false) === hidden
    ),
}));
const mockAccount = {
  id: 'account',
  address: makeAddress(4),
  label: 'Neighborhood savings',
};
const mockFriend = {
  id: 'friend',
  addedAt: 1,
  profileLastUpdated: 1,
  address: makeAddress(5),
  envoiName: 'neighborhood.voi',
  isFavorite: true,
  nickname: 'Mom',
};
jest.mock('@/store/walletStore', () => ({
  useAccounts: () => [mockAccount],
  useActiveAccount: () => null,
}));
beforeEach(() => {
  mockNetwork = 'voi-mainnet';
  useFriendsStore.setState({ isInitialized: true, friends: [mockFriend] });
});
let mockDismissSheet = () => {};
jest.mock('@gorhom/bottom-sheet', () => {
  const { useImperativeHandle } = require('react');
  return {
    BottomSheetModal: function MockSheet({
      children,
      ref,
      onChange,
      onDismiss,
    }: {
      children: React.ReactNode;
      ref: React.Ref<unknown>;
      onChange: (index: number) => void;
      onDismiss: () => void;
    }) {
      mockDismissSheet = onDismiss;
      useImperativeHandle(ref, () => ({
        present: () => onChange(0),
        dismiss: () => onChange(-1),
      }));
      return children;
    },
    BottomSheetFlatList: require('react-native').FlatList,
    useBottomSheet: () => ({ close: () => {} }),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/network', () => ({}));
jest.mock('@/services/envoi', () => ({}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/account/AccountAvatar', () => () => null);

it('marks a nickname, searches it and selects only the verified Envoi name', async () => {
  const onAccountSelect = jest.fn();
  const view = await render(
    <AccountRecipientModal
      isVisible
      onClose={jest.fn()}
      onAccountSelect={onAccountSelect}
    />
  );
  await fireEvent.press(view.getByText('Friends'));
  await fireEvent.changeText(view.getByPlaceholderText('Search...'), 'mom');
  expect(view.getAllByLabelText(/your nickname/)).not.toHaveLength(0);
  await fireEvent.press(view.getByText('“Mom”'));
  expect(onAccountSelect).toHaveBeenCalledWith(
    mockFriend.address,
    mockFriend.envoiName
  );
});

it('neither shows nor finds an Envoi name on Algorand', async () => {
  mockNetwork = 'algorand-mainnet';
  const onAccountSelect = jest.fn();
  const view = await render(
    <AccountRecipientModal
      isVisible
      onClose={jest.fn()}
      onAccountSelect={onAccountSelect}
    />
  );
  await fireEvent.press(view.getByText('Friends'));
  expect(view.getByText('“Mom”')).toBeTruthy();
  expect(view.queryByText(/neighborhood.voi/)).toBeNull();
  expect(view.queryByLabelText(/neighborhood.voi/)).toBeNull();
  await fireEvent.changeText(
    view.getByPlaceholderText('Search...'),
    'neighborhood.voi'
  );
  expect(view.queryByText('“Mom”')).toBeNull();
  await fireEvent.changeText(view.getByPlaceholderText('Search...'), 'mom');
  await fireEvent.press(view.getByText('“Mom”'));
  expect(onAccountSelect).toHaveBeenCalledWith(mockFriend.address, undefined);
});

it('explains how to add NFD friends when the address book is empty', async () => {
  mockNetwork = 'algorand-mainnet';
  useFriendsStore.setState({ friends: [] });
  const view = await render(
    <AccountRecipientModal
      isVisible
      onClose={jest.fn()}
      onAccountSelect={jest.fn()}
    />
  );
  await fireEvent.press(view.getByText('Friends'));
  expect(view.getByText('Add friends by NFD name or address.')).toBeTruthy();
});

it('says that the friends could not be loaded, not that there are none', async () => {
  const initialize = jest.fn(async () => {});
  useFriendsStore.setState({
    friends: [],
    isInitialized: false,
    lastError: 'Failed to load friends',
    initialize,
  });
  const view = await render(
    <AccountRecipientModal
      isVisible
      onClose={jest.fn()}
      onAccountSelect={jest.fn()}
    />
  );
  await fireEvent.press(view.getByText('Friends'));
  expect(view.getByText("Couldn't load your friends.")).toBeTruthy();
  expect(view.queryByText('No friends yet')).toBeNull();
  await fireEvent.changeText(view.getByPlaceholderText('Search...'), 'mom');
  expect(view.queryByText('No friends found')).toBeNull();
  initialize.mockClear();
  await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
  expect(initialize).toHaveBeenCalledTimes(1);
});

it('starts over after a close that only reports the dismissal', async () => {
  const onClose = jest.fn();
  const view = await render(
    <AccountRecipientModal
      isVisible
      onClose={onClose}
      onAccountSelect={jest.fn()}
    />
  );
  await fireEvent.press(view.getByText('Friends'));
  await fireEvent.changeText(view.getByPlaceholderText('Search...'), 'mom');
  await act(async () => mockDismissSheet());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(view.getByPlaceholderText('Search...').props.value).toBe('');
  expect(view.getByText(mockAccount.label)).toBeTruthy();
});
