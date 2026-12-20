import { act, renderHook } from '@testing-library/react-native';
import { addressSpellings } from '@/utils/__tests__/addressSpellings';
import { useRecipientSearch } from '../useRecipientSearch';

const mockState = {
  friends: [] as { address: string; envoiName: string }[],
  isInitialized: true,
};
jest.mock('@/store/friendsStore', () => ({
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
