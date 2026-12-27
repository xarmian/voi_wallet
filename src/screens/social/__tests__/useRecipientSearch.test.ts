import { act, renderHook } from '@testing-library/react-native';
import { addressSpellings } from '@/utils/__tests__/addressSpellings';
import { useRecipientSearch } from '../useRecipientSearch';

const mockState = {
  friends: [] as {
    address: string;
    envoiName: string;
    nickname?: string;
    nameAddress?: string;
    dismissedNameAddress?: string;
  }[],
  isInitialized: true,
  isLoading: false,
  lastError: null as string | null,
  initialize: () => Promise.resolve(),
};
jest.mock('@/store/friendsStore', () => ({
  useNetworkFriends: () => mockState.friends,
  useFriendsStore: (selector: (state: typeof mockState) => unknown) =>
    selector(mockState),
}));
jest.mock('@/services/envoi', () => ({}));

it('finds a friend by a non-canonical spelling of their address', async () => {
  const { canonical, alternatives } = addressSpellings();
  mockState.friends = [{ address: canonical, envoiName: 'alice.voi' }];
  const { result } = await renderHook(() => useRecipientSearch());
  await act(async () => result.current.setSearchQuery(alternatives[0]));
  expect(result.current.searchResults).toEqual([
    { address: canonical, name: 'alice.voi', isFriend: true },
  ]);
});

it.each([undefined, 'moved'])(
  'finds the nickname without putting it in the network name (moved to %s)',
  async (nameAddress) => {
    const { canonical: address } = addressSpellings();
    mockState.friends = [
      { address, envoiName: 'alice.voi', nickname: 'Mom', nameAddress },
    ];
    const { result } = await renderHook(() => useRecipientSearch());
    await act(async () => result.current.setSearchQuery('MOM'));
    expect(result.current.searchResults).toEqual([
      {
        address,
        isFriend: true,
        name: nameAddress ? undefined : 'alice.voi',
        nickname: 'Mom',
      },
    ]);
  }
);

it.each(['nameAddress', 'dismissedNameAddress'])(
  'excludes the old address when a name has moved (%s)',
  async (field) => {
    const { canonical: address } = addressSpellings();
    const { canonical: newAddress } = addressSpellings();
    mockState.friends = [
      { address, envoiName: 'alice.voi', [field]: newAddress },
    ];
    mockState.isInitialized = false;
    try {
      const { result } = await renderHook(() => useRecipientSearch());
      await act(async () => result.current.setSearchQuery('alice.voi'));
      expect(result.current.searchResults).not.toContainEqual(
        expect.objectContaining({ address })
      );
    } finally {
      mockState.isInitialized = true;
    }
  }
);

it('keeps a matching nickname query local', async () => {
  const { canonical: address } = addressSpellings();
  mockState.friends = [{ address, envoiName: 'alice.voi', nickname: 'Mom' }];
  const { result } = await renderHook(() => useRecipientSearch());
  await act(async () => result.current.setSearchQuery('Mom'));
  expect(result.current.searchPending).toBe(false);
});

it('searches the network only once the friends list is known', async () => {
  mockState.friends = [];
  mockState.isInitialized = false;
  try {
    const { result, rerender } = await renderHook(() => useRecipientSearch());
    await act(async () => result.current.setSearchQuery('alice'));
    expect(result.current.searchPending).toBe(false);
    mockState.isInitialized = true;
    await rerender({});
    expect(result.current.searchPending).toBe(true);
  } finally {
    mockState.isInitialized = true;
  }
});
