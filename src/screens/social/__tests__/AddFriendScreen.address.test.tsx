import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { useFriendsStore } from '@/store/friendsStore';
import { EnvoiService } from '@/services/envoi';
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
let mockNetwork = 'voi-mainnet';
const mockNfd = {
  searchNames: jest.fn(),
  getAddress: jest.fn(),
  getName: jest.fn(),
};
const mockSearchNames = jest.fn();
jest.mock('@/services/names/nfd', () => ({
  NfdNameService: { forNetwork: () => mockNfd },
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork,
}));
const mockGetName = jest.fn();
const mockSetParams = jest.fn();
const mockNavigate = jest.fn();
let mockQrResult: string | undefined;
jest.mock('@react-native-async-storage/async-storage', () => ({
  setItem: jest.fn(),
}));
jest.mock('@/services/envoi', () => ({
  EnvoiService: {
    forNetwork: jest.fn(() => ({
      getName: mockGetName,
      searchNames: mockSearchNames,
    })),
  },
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
  mockNetwork = 'voi-mainnet';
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
  expect(add).toHaveBeenCalledWith(address, 'Mom', 'voi-mainnet');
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

const debounce = () =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(410);
  });
it('uses NFD to search and add on Algorand without calling Envoi', async () => {
  mockNetwork = 'algorand-mainnet';
  const result = { name: 'alice.algo', address };
  mockNfd.searchNames.mockResolvedValue([result]);
  mockNfd.getAddress.mockResolvedValue(result);
  const view = await render(<AddFriendScreen />);
  await fireEvent.changeText(view.getByPlaceholderText(/NFD/), 'alice');
  await debounce();
  expect(mockNfd.searchNames).toHaveBeenCalledWith('alice');
  expect(view.getByText('alice.algo')).toBeTruthy();
  await fireEvent.press(view.getByText('Add'));
  expect(mockNfd.getAddress).toHaveBeenCalledWith('alice.algo');
  expect(Alert.alert).toHaveBeenCalledWith(
    'Friend Added',
    expect.stringContaining('alice.algo'),
    expect.any(Array)
  );
  expect(EnvoiService.forNetwork).not.toHaveBeenCalled();
});
it('clears results on switch and reruns the query, recognizing a saved address', async () => {
  useFriendsStore.setState({ friends: [saved] });
  mockSearchNames.mockResolvedValue([
    { name: 'alice.voi', address: makeAddress(2) },
  ]);
  mockNfd.searchNames.mockResolvedValue([{ name: 'alice.algo', address }]);
  const view = await render(<AddFriendScreen />);
  await fireEvent.changeText(view.getByPlaceholderText(field), 'alice');
  await debounce();
  expect(view.getByText('alice.voi')).toBeTruthy();
  mockNetwork = 'algorand-mainnet';
  await view.rerender(<AddFriendScreen />);
  expect(view.queryByText('alice.voi')).toBeNull();
  await debounce();
  expect(mockNfd.searchNames).toHaveBeenCalledWith('alice');
  expect(view.getByText('alice.algo')).toBeTruthy();
  expect(view.getByText('Friend')).toBeTruthy();
  expect(view.queryByText('Add')).toBeNull();
});
it('keeps the previous results on screen while the next keystroke debounces', async () => {
  mockSearchNames.mockResolvedValue([
    { name: 'alice.voi', address: makeAddress(2) },
  ]);
  const view = await render(<AddFriendScreen />);
  await fireEvent.changeText(view.getByPlaceholderText(field), 'alic');
  await debounce();
  expect(view.getByText('alice.voi')).toBeTruthy();
  await fireEvent.changeText(view.getByPlaceholderText(field), 'alice');
  expect(view.getByText('alice.voi')).toBeTruthy();
  expect(view.queryByText('Search for Friends')).toBeNull();
});
it('never sends text from a saved nickname to the name service', async () => {
  useFriendsStore.setState({ friends: [saved] });
  const view = await render(<AddFriendScreen />);
  await fireEvent.changeText(view.getByPlaceholderText(field), 'mom');
  await debounce();
  expect(mockSearchNames).not.toHaveBeenCalled();
  expect(view.getByText(/matches one of your nicknames/i)).toBeTruthy();
  mockNetwork = 'algorand-mainnet';
  await view.rerender(<AddFriendScreen />);
  await debounce();
  expect(mockNfd.searchNames).not.toHaveBeenCalled();
});
it('waits for the friends list before searching names', async () => {
  useFriendsStore.setState({
    isInitialized: false,
    isLoading: true,
    initialize: jest.fn(async () => {}),
  });
  const view = await render(<AddFriendScreen />);
  await fireEvent.changeText(view.getByPlaceholderText(field), 'alice');
  await debounce();
  expect(mockSearchNames).not.toHaveBeenCalled();
});
it('rechecks a scanned address when the network changes', async () => {
  mockQrResult = address;
  mockNfd.getName.mockResolvedValue({ address, name: 'alice.algo' });
  const view = await render(<AddFriendScreen />);
  await debounce();
  expect(view.getByText('Envoi name: alice.voi')).toBeTruthy();
  mockNetwork = 'algorand-mainnet';
  await view.rerender(<AddFriendScreen />);
  expect(view.queryByText(/alice.voi/)).toBeNull();
  await debounce();
  expect(view.getByText('NFD name: alice.algo')).toBeTruthy();
});
