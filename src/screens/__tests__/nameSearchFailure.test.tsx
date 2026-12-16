/**
 * The three screens that search Envoi names say so when a search fails,
 * instead of that the name doesn't exist, and only the newest search decides
 * what they show.
 */
import React from 'react';
import { View as MockView } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import AddFriendScreen from '../social/AddFriendScreen';
import NewMessageScreen from '../social/NewMessageScreen';
import AccountSearchScreen from '../wallet/AccountSearchScreen';

const mockSearchNames = jest.fn();
const mockGetName = jest.fn();
jest.mock('@/services/envoi', () => {
  const service = {
    searchNames: (pattern: string) => mockSearchNames(pattern),
    getName: (address: string) => mockGetName(address),
  };
  return {
    getEnvoi: () => service,
    EnvoiService: { forNetwork: () => service },
  };
});
jest.mock('@/store/friendsStore', () => {
  const state = {
    friends: [
      { address: 'ADDR-ZOE', envoiName: 'zoe.voi' },
      { address: 'ADDR-ZACK', envoiName: 'zack.voi' },
    ],
    isInitialized: true,
    initialize: () => {},
    getFriend: () => null,
    addFriend: async () => ({}),
    removeFriend: async () => {},
  };
  return {
    useFriendsStore: (select: (s: typeof state) => unknown) => select(state),
  };
});
jest.mock('@/store/messagesStore', () => {
  const state = { checkKeyRegistration: async () => true };
  return { useMessagesStore: () => state };
});
jest.mock('@/store/walletStore', () => {
  const account = { id: 'me', address: 'ME' };
  return { useActiveAccount: () => account };
});
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
jest.mock('../social/useMessagingSigner', () => ({
  useMessagingSigner: () => ({
    ready: true,
    isLedgerBacked: false,
    canUseMessaging: true,
  }),
}));
jest.mock('../social/MessagingSignerNotice', () => ({
  MessagingSignerNotice: () => null,
}));
jest.mock('@/components/ledger/LedgerPromptHost', () => () => null);
let mockRouteParams: { initialQuery?: string } | undefined;
jest.mock('@react-navigation/native', () => {
  const navigation = { navigate: () => {}, goBack: () => {} };
  return {
    useNavigation: () => navigation,
    useRoute: () => ({ params: mockRouteParams }),
    useFocusEffect: () => {},
  };
});
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('@/utils/haptics', () => ({ hapticImpact: () => {} }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => (
    <MockView>{children}</MockView>
  ),
}));
jest.mock('@/components/common/BlurredContainer', () => ({
  BlurredContainer: ({ children }: { children: React.ReactNode }) => (
    <MockView>{children}</MockView>
  ),
}));

const FAILED = "Couldn't Search Names";
const failure = new Error('network down');
const ADDRESS = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
const DEBOUNCE_MS = 400;

const match = (name: string) => ({ name, address: `ADDR-${name}` });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type View = Awaited<ReturnType<typeof render>>;
const wait = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
// Leaves the typed text's search still waiting for its debounce.
const type = (view: View, placeholder: string, text: string) =>
  fireEvent.changeText(view.getByPlaceholderText(placeholder), text);
const search = async (view: View, placeholder: string, text: string) => {
  await type(view, placeholder, text);
  await wait(DEBOUNCE_MS);
};
const isLoading = (view: View) =>
  JSON.stringify(view.toJSON()).includes('ActivityIndicator');

beforeEach(() => {
  jest.useFakeTimers();
  mockRouteParams = undefined;
  mockSearchNames.mockReset();
  mockGetName.mockReset().mockResolvedValue(null);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe.each([
  {
    name: 'Add Friend',
    Screen: AddFriendScreen,
    placeholder: 'Enter Envoi name',
    noResults: /No Envoi names match your search/,
  },
  {
    name: 'Account Search',
    Screen: AccountSearchScreen,
    placeholder: 'Address or Envoi name',
    noResults: /couldn't find any accounts/,
  },
  {
    name: 'New Message',
    Screen: NewMessageScreen,
    placeholder: 'Address or Envoi name',
    noResults: /No results found/,
  },
])('$name', ({ Screen, placeholder, noResults }) => {
  it('says a search failed, and Retry runs it again at once', async () => {
    mockSearchNames.mockRejectedValueOnce(failure);
    const view = await render(<Screen />);
    await search(view, placeholder, 'bob');

    expect(view.getByText(FAILED)).toBeTruthy();
    expect(view.getByText('Check your connection and try again.')).toBeTruthy();
    expect(view.queryByText(noResults)).toBeNull();
    expect(isLoading(view)).toBe(false);

    const retried = deferred<unknown[]>();
    mockSearchNames.mockReturnValueOnce(retried.promise);
    await fireEvent.press(view.getByRole('button', { name: 'Retry' }));
    expect(mockSearchNames.mock.calls).toEqual([['bob'], ['bob']]);
    expect(view.queryByText(FAILED)).toBeNull();
    expect(isLoading(view)).toBe(true);

    await act(async () => retried.resolve([match('bob.voi')]));
    expect(view.getByText('bob.voi')).toBeTruthy();
    expect(view.queryByText(FAILED)).toBeNull();
    expect(isLoading(view)).toBe(false);
  });

  it('announces the failure text, with the button outside the alert', async () => {
    mockSearchNames.mockRejectedValue(failure);
    const view = await render(<Screen />);
    await search(view, placeholder, 'bob');

    const alert = view.getByRole('alert');
    expect(alert.props.accessibilityLiveRegion).toBe('polite');
    expect(within(alert).getByText(FAILED)).toBeTruthy();
    expect(within(alert).queryByText('Retry')).toBeNull();
  });

  it('shows the no-results text when nothing matches', async () => {
    mockSearchNames.mockResolvedValue([]);
    const view = await render(<Screen />);
    await search(view, placeholder, 'bob');

    expect(view.getByText(noResults)).toBeTruthy();
    expect(view.queryByText(FAILED)).toBeNull();
  });

  it.each(['rejects', 'resolves'])(
    'keeps the newest results when an older search %s late',
    async (outcome) => {
      const older = deferred<unknown[]>();
      mockSearchNames
        .mockReturnValueOnce(older.promise)
        .mockResolvedValueOnce([match('bobby.voi')]);
      const view = await render(<Screen />);
      await search(view, placeholder, 'bob');
      await search(view, placeholder, 'bobby');
      expect(view.getByText('bobby.voi')).toBeTruthy();

      await act(async () =>
        outcome === 'rejects'
          ? older.reject(failure)
          : older.resolve([match('bob.voi')])
      );
      expect(view.getByText('bobby.voi')).toBeTruthy();
      expect(view.queryByText('bob.voi')).toBeNull();
      expect(view.queryByText(FAILED)).toBeNull();
    }
  );

  it('keeps loading when an older search fails before the newest ends', async () => {
    const older = deferred<unknown[]>();
    const newest = deferred<unknown[]>();
    mockSearchNames
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newest.promise);
    const view = await render(<Screen />);
    await search(view, placeholder, 'bob');
    await search(view, placeholder, 'bobby');

    await act(async () => older.reject(failure));
    expect(isLoading(view)).toBe(true);
    expect(view.queryByText(FAILED)).toBeNull();

    await act(async () => newest.resolve([]));
    expect(isLoading(view)).toBe(false);
    expect(view.getByText(noResults)).toBeTruthy();
  });

  it.each(['rejects', 'resolves'])(
    'shows nothing from a pending search that %s after the text is cleared',
    async (outcome) => {
      const pending = deferred<unknown[]>();
      mockSearchNames.mockReturnValueOnce(pending.promise);
      const view = await render(<Screen />);
      await search(view, placeholder, 'bob');
      expect(isLoading(view)).toBe(true);

      await type(view, placeholder, '');
      expect(isLoading(view)).toBe(false);
      await act(async () =>
        outcome === 'rejects'
          ? pending.reject(failure)
          : pending.resolve([match('bob.voi')])
      );
      expect(view.queryByText(FAILED)).toBeNull();
      expect(view.queryByText('bob.voi')).toBeNull();
      expect(view.queryByText(noResults)).toBeNull();
      expect(isLoading(view)).toBe(false);
    }
  );

  it.each(['bobby', 'b', ''])(
    'drops the notice when the text changes to "%s"',
    async (text) => {
      mockSearchNames.mockRejectedValue(failure);
      const view = await render(<Screen />);
      await search(view, placeholder, 'bob');
      expect(view.getByText(FAILED)).toBeTruthy();

      await type(view, placeholder, text);
      expect(view.queryByText(FAILED)).toBeNull();
    }
  );

  it('does not say "no results" before the changed text is searched', async () => {
    mockSearchNames
      .mockRejectedValueOnce(failure)
      .mockReturnValueOnce(new Promise(() => {}));
    const view = await render(<Screen />);
    await search(view, placeholder, 'bob');

    // After a failed search, then while a search is running.
    await type(view, placeholder, 'bobb');
    expect(view.queryByText(noResults)).toBeNull();
    await wait(DEBOUNCE_MS);
    expect(isLoading(view)).toBe(true);
    await type(view, placeholder, 'bobby');
    expect(view.queryByText(noResults)).toBeNull();
    expect(isLoading(view)).toBe(false);
  });
});

describe('Add Friend', () => {
  it('opens with the text it was given, which can then be edited', async () => {
    mockRouteParams = { initialQuery: 'bob' };
    mockSearchNames.mockResolvedValue([]);
    const view = await render(<AddFriendScreen />);
    await wait(DEBOUNCE_MS);
    expect(mockSearchNames.mock.calls).toEqual([['bob']]);

    const field = () => view.getByPlaceholderText('Enter Envoi name');
    await search(view, 'Enter Envoi name', 'bobby');
    expect(field().props.value).toBe('bobby');
    expect(mockSearchNames).toHaveBeenLastCalledWith('bobby');

    await type(view, 'Enter Envoi name', '');
    expect(field().props.value).toBe('');
  });
});

describe('Account Search', () => {
  const placeholder = 'Address or Envoi name';

  it('still shows an address whose name lookup found nothing', async () => {
    const view = await render(<AccountSearchScreen />);
    await search(view, placeholder, ADDRESS);

    expect(view.getByText(ADDRESS)).toBeTruthy();
    expect(view.queryByText(FAILED)).toBeNull();
    expect(mockSearchNames).not.toHaveBeenCalled();
  });

  it('stops at a search that ends after the screen is gone', async () => {
    const pending = deferred<unknown[]>();
    mockSearchNames.mockReturnValueOnce(pending.promise);
    const view = await render(<AccountSearchScreen />);
    await search(view, placeholder, 'bob');
    await view.unmount();

    await act(async () => pending.resolve([match('bob.voi')]));
    expect(mockGetName).not.toHaveBeenCalled();
  });
});

describe('New Message', () => {
  const placeholder = 'Address or Envoi name';

  it('keeps matching friends listed above the notice', async () => {
    mockSearchNames.mockRejectedValue(failure);
    const view = await render(<NewMessageScreen />);
    await search(view, placeholder, 'zo');

    expect(view.getByText('zoe.voi')).toBeTruthy();
    expect(view.queryByText('zack.voi')).toBeNull();
    const shown = JSON.stringify(view.toJSON());
    expect(shown.indexOf('zoe.voi')).toBeLessThan(shown.indexOf(FAILED));
    expect(shown).toContain(FAILED);
  });

  it.each(['finds nothing', 'fails'])(
    "drops the previous text's results when a search %s",
    async (outcome) => {
      mockSearchNames.mockResolvedValueOnce([match('bob.voi')]);
      const view = await render(<NewMessageScreen />);
      await search(view, placeholder, 'bob');
      expect(view.getByText('bob.voi')).toBeTruthy();

      if (outcome === 'fails') mockSearchNames.mockRejectedValueOnce(failure);
      else mockSearchNames.mockResolvedValueOnce([]);
      await search(view, placeholder, 'carol');
      expect(view.queryByText('bob.voi')).toBeNull();
      expect(view.queryByText('zoe.voi')).toBeNull();
    }
  );

  it("drops the previous text's results for one character, which is not searched", async () => {
    mockSearchNames.mockResolvedValueOnce([match('bob.voi')]);
    const view = await render(<NewMessageScreen />);
    await search(view, placeholder, 'bob');
    expect(view.getByText('bob.voi')).toBeTruthy();

    await search(view, placeholder, 'b');
    expect(view.queryByText('bob.voi')).toBeNull();
    expect(view.queryByText(/No results found/)).toBeNull();

    await search(view, placeholder, 'z');
    expect(view.getByText('zoe.voi')).toBeTruthy();
    expect(mockSearchNames.mock.calls).toEqual([['bob']]);
  });
});
