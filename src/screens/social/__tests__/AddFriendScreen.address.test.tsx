import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { useFriendsStore } from '@/store/friendsStore';
import AddFriendScreen from '../AddFriendScreen';

const address = makeAddress(1);
const saved = {
  id: 'friend',
  address,
  nickname: 'Mom',
  isFavorite: false,
  addedAt: 1,
  profileLastUpdated: 0,
};
const mockGetName = jest.fn();
const mockSetParams = jest.fn();
const mockNavigate = jest.fn();
let mockQrResult: string | undefined;
jest.mock('@react-native-async-storage/async-storage', () => ({}));
jest.mock('@/services/envoi', () => ({
  EnvoiService: { forNetwork: () => ({ getName: mockGetName }) },
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    setParams: mockSetParams,
    navigate: mockNavigate,
    getState: () => ({ key: 'stack' }),
  }),
  useRoute: () => ({ key: 'route', params: { qrResult: mockQrResult } }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
const add = jest.fn();
beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockQrResult = undefined;
  useFriendsStore.setState({
    friends: [],
    isInitialized: true,
    addFriendByAddress: add.mockResolvedValue(saved),
  });
  mockGetName.mockResolvedValue({ address, name: 'alice.voi' });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
const field = 'Envoi name or address';
it('looks up an address, adds it with a nickname and opens the saved id', async () => {
  const view = await render(<AddFriendScreen />);
  await fireEvent.changeText(view.getByPlaceholderText(field), address);
  expect(view.getByText(address)).toBeTruthy();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(400);
  });
  expect(mockGetName).toHaveBeenCalledWith(address);
  expect(view.getByText('Envoi name: alice.voi')).toBeTruthy();
  await fireEvent.changeText(view.getByLabelText('Your nickname'), 'Mom');
  await fireEvent.press(view.getByText('Add'));
  expect(add).toHaveBeenCalledWith(address, 'Mom');
  jest
    .mocked(Alert.alert)
    .mock.calls[0][2]?.find((b) => b.text === 'View Profile')
    ?.onPress?.();
  expect(mockNavigate).toHaveBeenCalledWith('FriendProfile', {
    friendId: saved.id,
  });
});
it('shows the existing friend instead of Add', async () => {
  useFriendsStore.setState({ friends: [saved] });
  const view = await render(<AddFriendScreen />);
  await fireEvent.changeText(view.getByPlaceholderText(field), address);
  expect(view.getByText('Already a friend')).toBeTruthy();
  expect(view.getByText('“Mom”')).toBeTruthy();
  expect(view.queryByText('Add')).toBeNull();
});
it('routes a scan back to this screen and consumes qrResult', async () => {
  const view = await render(<AddFriendScreen />);
  await fireEvent.press(view.getByLabelText('Scan QR code'));
  expect(mockNavigate).toHaveBeenCalledWith('QRScanner', {
    returnTo: { routeKey: 'route', navigatorKey: 'stack' },
  });
  mockQrResult = address;
  await view.rerender(<AddFriendScreen />);
  expect(view.getByPlaceholderText(field).props.value).toBe(address);
  expect(mockSetParams).toHaveBeenCalledWith({ qrResult: undefined });
});

it('ignores an older reverse lookup after the address changes', async () => {
  let finish!: (profile: unknown) => void;
  mockGetName
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockResolvedValueOnce(null);
  const view = await render(<AddFriendScreen />);
  for (const value of [address, makeAddress(2)]) {
    await fireEvent.changeText(view.getByPlaceholderText(field), value);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(400);
    });
  }
  await act(async () => finish({ address, name: 'alice.voi' }));
  expect(view.queryByText(/alice.voi/)).toBeNull();
  expect(view.getByText(makeAddress(2))).toBeTruthy();
});
