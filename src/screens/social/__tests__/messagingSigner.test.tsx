import React from 'react';
import { Alert, Text as MockText, View as MockView } from 'react-native';
import {
  act,
  fireEvent,
  render,
  renderHook,
} from '@testing-library/react-native';
import NewMessageScreen from '../NewMessageScreen';
import ChatScreen from '../ChatScreen';
import MessagesInboxScreen from '../MessagesInboxScreen';
import { MessagingSignerNotice } from '../MessagingSignerNotice';
import { useMessagingSigner } from '../useMessagingSigner';
import { getRekeyStateStrict, useActiveAccount } from '@/store/walletStore';
import { AccountType, LedgerUserRejectedError } from '@/types/wallet';
import { NetworkId } from '@/types/network';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { useNetworkStore } from '@/store/networkStore';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';

const {
  STANDARD: S,
  REKEYED: R,
  LEDGER: L,
  WATCH: W,
  REMOTE_SIGNER: Q,
  FALCON: F,
} = AccountType;
const source = () => ({
  id: 'source',
  address: 'SOURCE',
  type: R,
  authAddress: 'STALE',
  canSign: true,
});
const auth = () => ({ ...source(), id: 'auth', address: 'CHAIN', type: S });
let mockAccount = source();
let mockAccounts = [mockAccount, auth()];
/** What the wallet service reads, when it differs from the store's list. */
let mockWalletAccounts: typeof mockAccounts | undefined;
let mockFocused = true;
const mockFocusListeners = new Set<() => void>();
async function focus(value: boolean) {
  await act(async () => {
    mockFocused = value;
    mockFocusListeners.forEach((listener) => listener());
  });
}
const mockNavigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  canGoBack: () => true,
};
const mockMessages = {
  isInitialized: true,
  failedLoads: {},
  isKeyRegistered: true,
  hiddenThreads: new Set(),
  checkKeyRegistration: jest.fn(async () => true),
  fetchAllThreads: jest.fn(),
  fetchThreadMessages: jest.fn(),
  markThreadAsRead: jest.fn(),
  startPolling: jest.fn(),
  stopPolling: jest.fn(),
};
const mockRegister = jest.fn();
jest.mock('../useChatKeyRegistration', () => ({
  useChatKeyRegistration: () => ({ start: mockRegister, isBusy: false }),
}));
const mockFriends = {
  friends: [{ address: 'FRIEND', envoiName: 'Friend' }],
  isInitialized: true,
};
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
// The signing route is the real one, over the same chain and accounts.
let mockAuthAddress: string | undefined;
const mockRouteRekeyInfo = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: () => mockRouteRekeyInfo(),
    }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getCurrentWallet: async () => ({
      accounts: mockWalletAccounts ?? mockAccounts,
    }),
  },
}));
let mockFalconReady = true;
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: async () => mockFalconReady,
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
  useAccounts: () => mockAccounts,
  getRekeyStateStrict: jest.fn(),
}));
// The published network; a switch through the prompt publishes it.
jest.mock('@/store/networkStore', () => {
  const { create } = require('zustand');
  const store = create(() => ({
    currentNetwork: require('@/types/network').NetworkId.VOI_MAINNET,
    switchNetworkTurn: async (id: string) =>
      store.setState({ currentNetwork: id }),
  }));
  return {
    useNetworkStore: store,
    useCurrentNetwork: () =>
      store((state: { currentNetwork: string }) => state.currentNetwork),
  };
});
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: { friendAddress: 'FRIEND' } }),
  useFocusEffect: (callback: () => void) => {
    const React = require('react');
    const focused = React.useSyncExternalStore(
      (listener: () => void) => {
        mockFocusListeners.add(listener);
        return () => mockFocusListeners.delete(listener);
      },
      () => mockFocused
    );
    React.useEffect(
      () => (focused ? callback() : undefined),
      [callback, focused]
    );
  },
}));
jest.mock('@/store/messagesStore', () => ({
  useMessagesStore: (select: (state: typeof mockMessages) => unknown) =>
    select(mockMessages),
  useThread: () => undefined,
  useSortedThreads: () => [],
  useHiddenThreadsCount: () => 0,
  useShowHiddenThreads: () => false,
  useIsCatchingUp: () => false,
}));
jest.mock('@/store/friendsStore', () => ({
  useNetworkFriends: () => mockFriends.friends,
  useFriendsStore: (select: (state: unknown) => unknown) => select(mockFriends),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => () => null);
jest.mock('@/services/envoi', () => ({}));
let mockLocked = true;
const mockUnlock = jest.fn(async (_address: string, _signal?: AbortSignal) => {
  mockLocked = false;
});
jest.mock('@/components/ledger/LedgerPromptHost', () => () => null);
jest.mock('@/services/messaging', () => ({
  __esModule: true,
  default: {
    isLedgerChatKeyLocked: async () => mockLocked,
    unlockLedgerChatKey: (address: string, signal?: AbortSignal) =>
      mockUnlock(address, signal),
    getMessageFee: async () => ({ fee: 1000n, minFee: 1000n }),
    getOwnChatKeyStatus: async () => ({ kind: 'current', isReadable: true }),
  },
  checkPendingRegistration: async () => 'none',
  readChatKeyState: async () => ({ kind: 'current' }),
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/social/MessagingInfoModal', () => () => null);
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
jest.mock('@/components/social/MessageInput', () => ({
  __esModule: true,
  default: ({ disabled }: { disabled: boolean }) => (
    <MockText>{disabled ? 'send-disabled' : 'send-enabled'}</MockText>
  ),
}));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled: boolean;
    onPress: () => void;
  }) => (
    <MockText onPress={onPress} disabled={disabled}>
      {label}:{String(disabled)}
    </MockText>
  ),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

const probe = jest.mocked(getRekeyStateStrict);
const secret = jest.mocked(AccountSecureStorage.probeSecretPresenceStrict);
const explanation =
  "Encrypted messaging needs the key that signs for this account on Voi, and that key isn't in this wallet.";
const falconUnavailable = "This device can't use post-quantum accounts.";
const ledgerText =
  'Your chat key comes from your Ledger. Approve its request on the device to read and send messages on this phone. The first time, your Ledger asks twice for the same request. Approve a chat key request only when Voi Wallet asks for it.';
const errorText = 'Unable to verify messaging signer. Please try again.';
beforeEach(() => {
  jest.clearAllMocks();
  useNetworkStore.setState({ currentNetwork: NetworkId.VOI_MAINNET });
  setActiveNetworkResolver(() => useNetworkStore.getState().currentNetwork);
  mockFocused = true;
  mockAccount = source();
  mockAccounts = [mockAccount, auth()];
  mockWalletAccounts = undefined;
  mockMessages.isKeyRegistered = true;
  secret.mockReset().mockResolvedValue(true);
  mockFalconReady = true;
  mockAuthAddress = undefined;
  probe.mockReset().mockImplementation(async () => ({
    status: 'loaded',
    isRekeyed: !!mockAuthAddress,
    authAddress: mockAuthAddress,
    canSign: false,
  }));
  mockRouteRekeyInfo.mockReset().mockImplementation(async () => ({
    isRekeyed: !!mockAuthAddress,
    authAddress: mockAuthAddress,
  }));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/** Make the account `type`, rekeyed to a record of `authType`. */
function hold(type: AccountType, authType?: AccountType | 'missing') {
  mockAccount.type = type;
  mockAccounts = [mockAccount];
  if (!authType) return;
  mockAuthAddress = 'CHAIN';
  if (authType !== 'missing') mockAccounts.push({ ...auth(), type: authType });
}

function assertCapability(
  view: Awaited<ReturnType<typeof render>>,
  Screen: typeof ChatScreen,
  allowed: boolean
) {
  if (Screen === ChatScreen)
    expect(
      view.getByText(allowed ? 'send-enabled' : 'send-disabled')
    ).toBeTruthy();
  if (Screen === NewMessageScreen)
    view
      .getAllByText('Friend')
      .forEach((item) =>
        allowed ? expect(item).toBeEnabled() : expect(item).toBeDisabled()
      );
  if (Screen === MessagesInboxScreen) {
    if (allowed) expect(view.getByText('No messages yet')).toBeTruthy();
    else expect(view.queryByText('No messages yet')).toBeNull();
  }
}

describe.each([NewMessageScreen, ChatScreen, MessagesInboxScreen])(
  '%p',
  (Screen) => {
    // New Message signs nothing, so it opens on any network; it still checks
    // the signer on the messaging network while another one is active.
    beforeEach(() => {
      if (Screen === NewMessageScreen)
        useNetworkStore.setState({
          currentNetwork: NetworkId.ALGORAND_MAINNET,
        });
    });

    // The type of the account, and of the record at the address it is rekeyed
    // to, if it is: 'missing' when no record is there.
    it.each<[string, AccountType, AccountType | 'missing' | undefined, string]>(
      [
        ['STANDARD', S, undefined, 'source'],
        ['post-quantum', F, undefined, 'source'],
        ['rekeyed to held STANDARD', R, S, 'auth'],
        // TASK-425 U3: a retained REKEYED auth key signs too.
        ['rekeyed to a retained REKEYED key', R, R, 'auth'],
        ['upgraded to post-quantum', S, F, 'auth'],
        ['retained key, unrekeyed on Voi', R, undefined, 'source'],
        ['WATCH rekeyed to held STANDARD', W, S, 'auth'],
        ['REMOTE_SIGNER rekeyed to held STANDARD', Q, S, 'auth'],
        ['LEDGER rekeyed to held STANDARD', L, S, 'auth'],
        ['LEDGER rekeyed to post-quantum', L, F, 'auth'],
      ]
    )('allows %s', async (_name, type, authType, signerId) => {
      hold(type, authType);
      // Only the key that signs now has to be here.
      secret.mockImplementation(async (id) => id === signerId);
      const view = await render(<Screen />);
      expect(probe).toHaveBeenCalledWith('SOURCE', NetworkId.VOI_MAINNET);
      assertCapability(view, Screen, true);
      expect(secret).toHaveBeenCalledWith(signerId);
      expect(view.queryByText(explanation)).toBeNull();
    });

    it.each<[string, AccountType, AccountType | 'missing' | undefined]>([
      ['REMOTE_SIGNER', Q, undefined],
      ['WATCH', W, undefined],
      ['rekeyed to a missing key', R, 'missing'],
      ['rekeyed to a WATCH account', S, W],
      ['rekeyed to a REMOTE_SIGNER', S, Q],
      // A post-quantum record signs only as itself.
      ['post-quantum, rekeyed to held STANDARD', F, S],
      ['post-quantum, rekeyed to post-quantum', F, F],
    ])('refuses %s', async (_name, type, authType) => {
      hold(type, authType);
      const view = await render(<Screen />);
      assertCapability(view, Screen, false);
      expect(view.getByText(explanation)).toBeTruthy();
    });

    it.each<[string, AccountType | undefined]>([
      ['the account', undefined],
      ['its signer', S],
    ])(
      'refuses when %s was just moved to an airgap signer, before the store shows it',
      async (_name, authType) => {
        hold(S, authType);
        const moved = mockAccounts[mockAccounts.length - 1];
        mockWalletAccounts = mockAccounts.map((account) =>
          account === moved ? { ...account, type: Q } : account
        );
        const view = await render(<Screen />);
        assertCapability(view, Screen, false);
        expect(view.getByText(explanation)).toBeTruthy();
        expect(secret).not.toHaveBeenCalled();
      }
    );

    it.each<[string, AccountType, AccountType | undefined]>([
      ['the account', L, undefined],
      ['the signer of a STANDARD account', S, L],
      ['the signer of a WATCH account', W, L],
      ['the signer of another LEDGER', L, L],
    ])(
      'unlocks a Ledger as %s only after a tap',
      async (_name, type, authType) => {
        hold(type, authType);
        mockLocked = true;
        const view = await render(<Screen />);
        assertCapability(view, Screen, false);
        expect(view.getByText(ledgerText)).toBeTruthy();
        expect(mockUnlock).not.toHaveBeenCalled();
        expect(view.queryByText('Ledger Not Supported')).toBeNull();
        await fireEvent.press(view.getByText('Unlock with Ledger:false'));
        expect(mockUnlock).toHaveBeenCalledWith('SOURCE', undefined);
        assertCapability(view, Screen, true);
        expect(view.queryByText(ledgerText)).toBeNull();
        expect(Alert.alert).not.toHaveBeenCalled();
      }
    );

    it.each<[string, AccountType, AccountType | undefined]>([
      ['the account', S, undefined],
      ['the signer', S, R],
      ['a post-quantum signer', S, F],
      ['a post-quantum account', F, undefined],
    ])(
      'refuses when the stored key of %s is gone',
      async (_name, type, authType) => {
        hold(type, authType);
        const signerId = authType ? 'auth' : 'source';
        secret.mockImplementation(async (id) => id !== signerId);
        const view = await render(<Screen />);
        assertCapability(view, Screen, false);
        expect(view.getByText(explanation)).toBeTruthy();
      }
    );

    it.each<[string, AccountType, AccountType | undefined]>([
      ['a post-quantum account', F, undefined],
      ['an account upgraded to post-quantum', S, F],
    ])(
      "says when %s can't be used on this device",
      async (_name, type, authType) => {
        hold(type, authType);
        mockFalconReady = false;
        const view = await render(<Screen />);
        assertCapability(view, Screen, false);
        expect(view.getByText(falconUnavailable)).toBeTruthy();
        expect(view.queryByText(explanation)).toBeNull();
      }
    );

    it('offers Retry when the route was resolved without the rekey', async () => {
      hold(S, L);
      // The route takes a read that failed as "not rekeyed".
      mockRouteRekeyInfo.mockResolvedValueOnce({
        isRekeyed: false,
        unavailable: true,
      });
      const view = await render(<Screen />);
      assertCapability(view, Screen, false);
      expect(view.getByText(errorText)).toBeTruthy();
    });

    it('disables pending; refocus probes again; balance replacements do not probe', async () => {
      let resolve!: (
        state: Awaited<ReturnType<typeof getRekeyStateStrict>>
      ) => void;
      probe.mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        })
      );
      const view = await render(<Screen />);
      assertCapability(view, Screen, false);
      await act(async () =>
        resolve({ status: 'loaded', isRekeyed: false, canSign: false })
      );
      assertCapability(view, Screen, true);
      const count = probe.mock.calls.length;
      const secrets = secret.mock.calls.length;
      mockAccounts = mockAccounts.map((account) => ({ ...account }));
      mockAccount = { ...mockAccount };
      await view.rerender(<Screen />);
      expect(probe).toHaveBeenCalledTimes(count);
      expect(secret).toHaveBeenCalledTimes(secrets);
      assertCapability(view, Screen, true);
      await focus(false);
      await focus(true);
      expect(probe).toHaveBeenCalledTimes(count + 1);
      assertCapability(view, Screen, true);
      expect(Alert.alert).not.toHaveBeenCalled();
    });

    it('passes the active account to markThreadAsRead from Chat focus (TASK-462)', async () => {
      if (Screen !== ChatScreen) return;
      await render(<ChatScreen />);
      expect(mockMessages.markThreadAsRead).toHaveBeenCalledWith(
        'FRIEND',
        'SOURCE'
      );
    });

    it.each(['chain', 'secret'])(
      '%s error shows inline Retry and recovers without alerts',
      async (failure) => {
        if (failure === 'chain')
          probe.mockRejectedValueOnce(new Error('offline'));
        else secret.mockRejectedValueOnce(new Error('keychain unavailable'));
        const view = await render(<Screen />);
        expect(view.getByText(errorText)).toBeTruthy();
        expect(view.queryByText('Checking messaging status...')).toBeNull();
        assertCapability(view, Screen, false);
        await fireEvent.press(view.getByText('Retry:undefined'));
        expect(view.queryByText(errorText)).toBeNull();
        assertCapability(view, Screen, true);
        expect(Alert.alert).not.toHaveBeenCalled();
      }
    );
  }
);

it('explains the disabled Inbox registration action', async () => {
  mockAccount.type = AccountType.WATCH;
  mockMessages.isKeyRegistered = false;
  const view = await render(<MessagesInboxScreen />);
  expect(view.getByText(explanation)).toBeTruthy();
  expect(view.queryByText('Enable Messaging:false')).toBeNull();
});

it('does not sync or poll when Inbox registration resolves after blur (TASK-462)', async () => {
  let resolve!: (registered: boolean) => void;
  mockMessages.checkKeyRegistration.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  const view = await render(<MessagesInboxScreen />);
  mockMessages.fetchAllThreads.mockClear();
  mockMessages.startPolling.mockClear();
  await focus(false);
  await act(async () => resolve(true));
  expect(mockMessages.fetchAllThreads).not.toHaveBeenCalled();
  expect(mockMessages.startPolling).not.toHaveBeenCalled();
  view.unmount();
});

it('Enable Messaging starts a registration', async () => {
  mockMessages.isKeyRegistered = false;
  const view = await render(<MessagesInboxScreen />);
  expect(mockRegister).not.toHaveBeenCalled();
  await fireEvent.press(view.getByText('Enable Messaging:false'));
  expect(mockRegister).toHaveBeenCalledTimes(1);
  view.unmount();
});

// Chat sends and both screens register the messaging key, which sign on the
// messaging network: opened while another network is active, they offer the
// switch first instead of failing with the network-changed text.
describe.each([
  ['Chat', ChatScreen, 'send-enabled'],
  ['Inbox', MessagesInboxScreen, 'No messages yet'],
] as const)('%s opened on another network', (_name, Screen, content) => {
  const PROMPT = 'This request is for Voi Network; you are on Algorand.';
  beforeEach(() => {
    useNetworkStore.setState({ currentNetwork: NetworkId.ALGORAND_MAINNET });
  });

  it('shows the switch prompt instead of messaging', async () => {
    const view = await render(<Screen />);
    expect(view.getByText(PROMPT)).toBeTruthy();
    expect(view.getByText('Switch')).toBeTruthy();
    expect(view.queryByText(content)).toBeNull();
    expect(mockRegister).not.toHaveBeenCalled();
    view.unmount();
  });

  it('Switch makes the messaging network active and shows messaging', async () => {
    const view = await render(<Screen />);
    await act(async () => {
      await fireEvent.press(view.getByText('Switch'));
    });
    expect(useNetworkStore.getState().currentNetwork).toBe(
      messagingNetworkId()
    );
    expect(await view.findByText(content)).toBeTruthy();
    expect(view.queryByText(PROMPT)).toBeNull();
    view.unmount();
  });

  it('Cancel goes back without switching', async () => {
    const view = await render(<Screen />);
    await fireEvent.press(view.getByText('Cancel'));
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    expect(useNetworkStore.getState().currentNetwork).toBe(
      NetworkId.ALGORAND_MAINNET
    );
    view.unmount();
  });
});

it('silently cancels an unlock and allows another attempt', async () => {
  hold(L);
  mockLocked = true;
  mockUnlock.mockRejectedValueOnce(Error('Signing cancelled'));
  const v = await render(<ChatScreen />);
  await fireEvent.press(v.getByText('Unlock with Ledger:false'));
  expect(Alert.alert).not.toHaveBeenCalled();
  const rejection = new LedgerUserRejectedError('Rejected on Ledger');
  mockUnlock.mockRejectedValueOnce(rejection);
  await fireEvent.press(v.getByText('Unlock with Ledger:false'));
  expect(Alert.alert).toHaveBeenCalledWith('Ledger', rejection.message);
});

it('keeps the signer and unlock stable across unchanged renders', async () => {
  hold(L);
  mockLocked = true;
  const { result, rerender } = await renderHook(() =>
    useMessagingSigner(useActiveAccount())
  );
  const signer = result.current;
  expect(signer.isLedgerLocked).toBe(true);
  await rerender({});
  expect(result.current.unlock).toBe(signer.unlock);
  expect(result.current).toBe(signer);
});

it('finishes a pending Ledger unlock across a notice remount', async () => {
  hold(L);
  mockLocked = true;
  let approve!: () => void;
  const canceled = jest.fn();
  mockUnlock.mockImplementationOnce(async (_, signal) => {
    signal?.addEventListener('abort', canceled);
    await new Promise<void>((resolve) => {
      approve = resolve;
    });
    if (!signal?.aborted) mockLocked = false;
  });
  function EmptyState({ version }: { version: number }) {
    const signer = useMessagingSigner(useActiveAccount());
    return <MessagingSignerNotice key={version} signer={signer} />;
  }
  const v = await render(<EmptyState version={1} />);
  await act(async () => {
    void v.getByText('Unlock with Ledger:false').props.onPress();
  });
  expect(v.getByText('Unlock with Ledger:true')).toBeTruthy();
  await v.rerender(<EmptyState version={2} />);
  expect(v.getByText('Unlock with Ledger:false')).toBeTruthy();
  expect(mockUnlock.mock.calls[0][1]?.aborted).not.toBe(true);
  expect(canceled).not.toHaveBeenCalled();
  await act(async () => approve());
  expect(v.queryByText(ledgerText)).toBeNull();
  expect(mockUnlock).toHaveBeenCalledTimes(1);
  expect(Alert.alert).not.toHaveBeenCalled();
});
