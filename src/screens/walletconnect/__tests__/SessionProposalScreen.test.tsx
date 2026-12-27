import React from 'react';
import type {
  NavigationAction,
  NavigationState,
} from '@react-navigation/native';
import {
  Alert,
  AppState,
  StyleSheet,
  TouchableOpacity,
  type AppStateStatus,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Toast from 'react-native-toast-message';
import {
  RequestCoordinator,
  EXIT_ANSWERS,
  type RequestRef,
  type ExitReason,
} from '@/services/walletconnect/requestCoordinator';
import { HandledStore } from '@/services/walletconnect/handledStore';
import {
  proposalRefFor,
  v1ProposalRefFor,
} from '@/services/walletconnect/requestRefs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react-native';
import { SecureKeyManager as Keys } from '@/services/secure/keyManager';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountMetadata, AccountType } from '@/types/wallet';
import {
  VOI_CHAIN_DATA,
  ALGORAND_MAINNET_CHAIN_DATA,
} from '@/services/walletconnect/__tests__/chainFixtures';
import { setTestNetworksShownResolver } from '@/services/network/config';
import {
  WalletConnectRestartRequiredError,
  WalletConnectUnsupportedChainError,
} from '@/services/walletconnect';

const mockApprove = jest.fn();
const mockV1Approve = jest.fn();
const mockDirectReject = jest.fn();
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { getSigningInfo: jest.fn() },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: jest.fn() },
}));
jest.mock('@/services/walletconnect', () => ({
  ...jest.requireActual('@/services/walletconnect/config'),
  getNetworkNameByChainId: jest.requireActual('@/services/walletconnect/utils')
    .getNetworkNameByChainId,
  WalletConnectUnsupportedChainError: class extends Error {
    constructor() {
      super(
        "This dApp asked to connect on a network Voi Wallet doesn't support."
      );
    }
  },
  WalletConnectRestartRequiredError: class extends Error {
    constructor() {
      super('Restart the app to connect to dApps again.');
    }
  },
  WalletConnectService: {
    getInstance: () => ({
      approveSession: mockApprove,
      rejectSession: mockDirectReject,
    }),
  },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({
      approveSession: mockV1Approve,
      rejectSession: mockDirectReject,
    }),
  },
}));
let mockAllowUnsupported = false;
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: mockAllowUnsupported }),
  },
}));
jest.mock('@/components/common/UniversalHeader', () => {
  const { Pressable, Text } = require('react-native');
  return function Header({ onBackPress }: { onBackPress: () => void }) {
    return (
      <Pressable onPress={onBackPress}>
        <Text>Header back</Text>
      </Pressable>
    );
  };
});
jest.mock('@/components/walletconnect/AccountSelectionItem', () => {
  const { Text } = require('react-native');
  return function AccountItem({
    account,
    isSelected,
    onToggleSelection,
  }: {
    account: AccountMetadata;
    isSelected: boolean;
    onToggleSelection: (id: string) => void;
  }) {
    return (
      <Text
        accessibilityRole="switch"
        accessibilityState={{ checked: isSelected }}
        onPress={() => onToggleSelection(account.id)}
      >
        {account.label}
      </Text>
    );
  };
});
// The real hook over the mocked light theme, so the button styles render.
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: jest.requireActual('@/hooks/useThemedStyles')
    .useThemedStyles,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 750,
    height: 1334,
    scale: 2,
    fontScale: mockFontScale,
  }),
}));
afterEach(() => {
  mockFontScale = 1;
});
let mockLocked = false;
let mockGrantValid = false;
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      isLocked: mockLocked,
      isAuthenticated: !mockLocked,
      biometricEnabled: false,
    },
  }),
}));
// AuthContext writes the unlock state here on every transition; mirror the
// mocked auth state.
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: {
    isUnlocked: () => !mockLocked,
    setUnlocked: () => {},
    subscribe: () => () => {},
  },
}));
jest.mock('@/services/auth/reviewGrant', () => ({
  reviewGrant: {
    subscribe: () => () => {},
    isValid: () => mockGrantValid,
    leave: jest.fn(),
    revoke: jest.fn(),
    touch: jest.fn(),
  },
  walletConnectRequestKey: (a: string, b: string | number) =>
    JSON.stringify([a, String(b)]),
  walletConnectProposalKey: (a: string, b: string | number) =>
    JSON.stringify([a, `proposal-${b}`]),
}));
// The gate itself is covered by TASK-437's tests; render what it is given.
jest.mock('@/components/walletconnect/LockedRequestGate', () => {
  const { Pressable, Text } = require('react-native');
  return function Gate(props: {
    dapp?: { name?: string; url?: string };
    network: string;
    onReject: () => void;
  }) {
    return (
      <>
        <Text>Unlock to review</Text>
        <Text>{props.dapp?.name}</Text>
        <Text>{props.dapp?.url}</Text>
        <Text>{props.network}</Text>
        <Pressable onPress={props.onReject}>
          <Text>Reject</Text>
        </Pressable>
      </>
    );
  };
});
const navigationStub = () => {
  const listeners = new Set<() => void>();
  return {
    addListener: jest.fn((_event: string, listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    leave: () => [...listeners].forEach((listener) => listener()),
    navigate: jest.fn(),
    goBack: jest.fn(),
    popTo: jest.fn(),
    canGoBack: () => true,
    getState: () => ({ routes: [{ key: 'proposal-route' }] }),
    dispatch: jest.fn((thunk: (state: NavigationState) => NavigationAction) => {
      const action = thunk({ key: 'proposal-stack' } as NavigationState);
      expect(action.target).toBe('proposal-stack');
      expect(action.type).toBe('POP');
      return action;
    }),
  };
};

import { ConnectReview } from '../SessionProposalScreen';
import { routeReviewBinding } from '@/services/walletconnect/reviewBinding';

// Every result the review shows through its binding, in order.
const shownResult = jest.fn();
// The route's result surface is an alert (it has no card): the only alert or
// toast a review ending shows is the result itself, through the binding.
const expectOnlyResult = (title: string, message: string) => {
  expect(shownResult.mock.calls).toEqual([[title, message]]);
  expect(jest.mocked(Alert.alert).mock.calls).toEqual([[title, message]]);
  expect(Toast.show).not.toHaveBeenCalled();
};

// A route stand-in: the host is the production surface now, so this binds the
// review to the stub navigation the way a router-hosted surface would.
function SessionProposalScreen({
  navigation,
  route,
}: {
  navigation: Parameters<typeof routeReviewBinding>[0];
  route: {
    key: string;
    params?: React.ComponentProps<typeof ConnectReview>['params'];
  };
}) {
  const binding = React.useMemo(() => {
    const routeBinding = routeReviewBinding(navigation, route.key);
    return {
      ...routeBinding,
      showResult: (title: string, message?: string) => {
        shownResult(title, message);
        routeBinding.showResult(title, message);
      },
    };
  }, [navigation, route.key]);
  return <ConnectReview params={route.params} binding={binding} />;
}

const rekeyed = {
  id: 'rk',
  address: 'RK',
  label: 'Rekeyed',
  type: AccountType.REKEYED,
  canSign: false,
} as AccountMetadata;
const standard = {
  id: 'std',
  address: 'STD',
  label: 'Standard',
  type: AccountType.STANDARD,
} as AccountMetadata;
const proposal = {
  id: 518,
  pairingTopic: 'test-pairing',
  requiredNamespaces: {
    algorand: { chains: [VOI_CHAIN_DATA.chainId], methods: [], events: [] },
  },
  optionalNamespaces: {
    algorand: {
      chains: [ALGORAND_MAINNET_CHAIN_DATA.chainId],
      methods: [],
      events: [],
    },
  },
  proposer: { metadata: { name: 'dApp', icons: [] } },
};

interface FiberLike {
  elementType: unknown;
  memoizedProps: { style?: unknown } | null;
  return: FiberLike | null;
}

// The opacity of the style the screen gives the Connect TouchableOpacity.
// TouchableOpacity animates its host view toward that opacity with the native
// driver, which never runs under jest, so the host view keeps its mount-time
// opacity; read the style the screen passes instead.
const connectOpacity = (
  screen: Pick<Awaited<ReturnType<typeof render>>, 'getByRole'>
) => {
  const host = screen.getByRole('button', { name: 'Connect' });
  let fiber = (host as unknown as { unstable_fiber: FiberLike | null })
    .unstable_fiber;
  while (fiber && fiber.elementType !== TouchableOpacity) fiber = fiber.return;
  if (!fiber) throw new Error('Connect is not a TouchableOpacity');
  return StyleSheet.flatten(fiber.memoizedProps?.style as never)?.opacity;
};

it('disables approval while probing, shows partial eligibility and errors, and retries', async () => {
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([rekeyed, standard]);
  let release!: (state: any) => void;
  jest
    .mocked(Keys.getSigningInfo)
    .mockReset()
    .mockImplementation(async (address) => ({
      canSign: true,
      signingAddress: address,
      isRekeyed: false,
      scheme: 'ed25519' as const,
    }))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    )
    .mockImplementationOnce(async () => ({
      canSign: true,
      signingAddress: 'STD',
      isRekeyed: false,
      scheme: 'ed25519' as const,
    }))
    .mockRejectedValueOnce(new Error('offline'));
  const screen = await render(
    <SessionProposalScreen
      navigation={navigationStub() as unknown as ScreenProps['navigation']}
      route={{ key: 'proposal-route', params: { proposal } } as any}
    />
  );
  expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  expect(connectOpacity(screen)).toBe(0.5);
  // Disabled from mount, so the rendered view starts at the dimmed opacity.
  expect(
    StyleSheet.flatten(
      screen.getByRole('button', { name: 'Connect' }).props.style
    ).opacity
  ).toBe(0.5);
  await act(async () => {
    release({
      signingAddress: 'RK',
      canSign: true,
      isRekeyed: true,
      scheme: 'ed25519',
    });
  });
  expect(screen.getByText('Only on Voi Network')).toBeTruthy();
  expect(
    screen.getByText("Couldn't check signing authority for 1 account(s)")
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  expect(connectOpacity(screen)).toBeUndefined();
  expect(screen.getByText('Rekeyed')).toBeTruthy();
  expect(screen.getByText('Standard')).toBeTruthy();
  jest.mocked(Keys.getSigningInfo).mockResolvedValue({
    signingAddress: 'RK',
    canSign: true,
    isRekeyed: true,
    scheme: 'ed25519' as const,
  });
  await fireEvent.press(screen.getByText('Retry'));
  await waitFor(() => expect(screen.queryByText('Retry')).toBeNull());
  expect(Keys.getSigningInfo).toHaveBeenCalledTimes(8);
  expect(screen.queryByText('Only on Voi Network')).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Connect' }));
  expect(mockApprove).toHaveBeenCalledWith(proposal, [rekeyed, standard], {
    [rekeyed.id]: [VOI_CHAIN_DATA.chainId, ALGORAND_MAINNET_CHAIN_DATA.chainId],
    [standard.id]: [
      VOI_CHAIN_DATA.chainId,
      ALGORAND_MAINNET_CHAIN_DATA.chainId,
    ],
  });
});

// TASK-518: navigate('Main') pushes a second Main, so Back from Home exposed
// the already-approved Connect page. Success pops its own Connect route and
// shows no alert: the presenting surface's result says it connected.
it('U6 pops its own Connect route on success and shows no alert, B untouched', async () => {
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([standard]);
  jest.mocked(Keys.getSigningInfo).mockResolvedValue({
    canSign: true,
    signingAddress: 'STD',
    isRekeyed: false,
    scheme: 'ed25519' as const,
  } as never);
  mockApprove.mockResolvedValue(undefined);
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const navigation = navigationStub();
  const order: string[] = [];
  navigation.dispatch.mockImplementation((thunk) => {
    const action = thunk({ key: 'proposal-stack' } as NavigationState);
    expect(action).toEqual({
      type: 'POP',
      target: 'proposal-stack',
      payload: { count: 1 },
    });
    order.push('pop');
    return action;
  });
  alertSpy.mockImplementation(() => {
    order.push('alert');
  });
  const screen = await render(
    <SessionProposalScreen
      navigation={navigation as unknown as ScreenProps['navigation']}
      route={{ key: 'proposal-route', params: { proposal } } as any}
    />
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(order).toEqual(['pop']));

  expect(navigation.dispatch).toHaveBeenCalledWith(expect.any(Function));
  expect(navigation.navigate).not.toHaveBeenCalled();
  expect(navigation.dispatch).toHaveBeenCalledTimes(1);
  expect(alertSpy).not.toHaveBeenCalled();
  expect(shownResult).not.toHaveBeenCalled();
  expect(Toast.show).not.toHaveBeenCalled();
  alertSpy.mockRestore();
});

const view = (params: object) => (
  <SessionProposalScreen
    navigation={navigationStub() as unknown as ScreenProps['navigation']}
    route={{ key: 'proposal-route', params } as any}
  />
);
const signingInfo = (canSign: boolean) => ({
  canSign,
  signingAddress: 'RK',
  isRekeyed: false,
  scheme: 'ed25519' as const,
});

it('blocks Connect until Retry confirms the required network for the selected accounts', async () => {
  const decide = jest.spyOn(coordinator, 'decide');
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([rekeyed, standard]);
  jest.mocked(Keys.getSigningInfo).mockImplementation(async (_, network) => {
    if (network === 'voi-mainnet') throw new Error('offline');
    return signingInfo(true);
  });
  const screen = await render(view({ proposal }));
  await screen.findByText('Retry');
  expect(screen.getAllByText('Only on Algorand Mainnet')).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  const notice =
    "This dApp requires Voi Network, and that check didn't finish. Tap Retry before you connect.";
  expect(screen.getByText(notice)).toBeTruthy();
  await pressApprove(screen);
  expect(decide).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
  expect(mockDirectReject).not.toHaveBeenCalled();
  expect(answers).toEqual([]);

  jest.mocked(Keys.getSigningInfo).mockResolvedValue(signingInfo(true));
  await fireEvent.press(screen.getByText('Retry'));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  expect(screen.queryByText(notice)).toBeNull();
  await pressApprove(screen);
  const both = [VOI_CHAIN_DATA.chainId, ALGORAND_MAINNET_CHAIN_DATA.chainId];
  expect(mockApprove).toHaveBeenCalledWith(proposal, [rekeyed, standard], {
    [rekeyed.id]: both,
    [standard.id]: both,
  });
});

it('restores a chosen account after it disappears for one Retry', async () => {
  const third = { ...standard, id: 'third', address: 'THIRD', label: 'Third' };
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([rekeyed, standard, third]);
  jest
    .mocked(Keys.getSigningInfo)
    .mockImplementation(async (address, network) => {
      if (address === third.address && network === 'algorand-mainnet')
        throw new Error('offline');
      return signingInfo(true);
    });
  const screen = await render(view({ proposal }));
  await screen.findByText('Retry');
  await fireEvent.press(screen.getByText('Third'));
  expect(screen.getByText('Third')).not.toBeChecked();
  expect(screen.getByText('Rekeyed')).toBeChecked();
  expect(screen.getByText('Standard')).toBeChecked();

  jest.mocked(Keys.getSigningInfo).mockImplementation(async (address) => {
    if (address === rekeyed.address) throw new Error('offline');
    return signingInfo(true);
  });
  await fireEvent.press(screen.getByText('Retry'));
  await waitFor(() => expect(screen.queryByText('Rekeyed')).toBeNull());
  expect(screen.getByText('Standard')).toBeChecked();
  expect(screen.getByText('Third')).not.toBeChecked();

  jest.mocked(Keys.getSigningInfo).mockResolvedValue(signingInfo(true));
  await fireEvent.press(screen.getByText('Retry'));
  expect(await screen.findByText('Rekeyed')).toBeChecked();
  expect(screen.getByText('Standard')).toBeChecked();
  expect(screen.getByText('Third')).not.toBeChecked();
});

it('keeps only the chosen account selected when Retry recovers a third account', async () => {
  const third = { ...standard, id: 'third', address: 'THIRD', label: 'Third' };
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([rekeyed, standard, third]);
  jest.mocked(Keys.getSigningInfo).mockImplementation(async (address) => {
    if (address === third.address) throw new Error('offline');
    return signingInfo(true);
  });
  const screen = await render(view({ proposal }));
  await screen.findByText('Retry');
  expect(screen.queryByText('Third')).toBeNull();
  await fireEvent.press(screen.getByText('Rekeyed'));
  expect(screen.getByText('Rekeyed')).not.toBeChecked();

  jest.mocked(Keys.getSigningInfo).mockResolvedValue(signingInfo(true));
  await fireEvent.press(screen.getByText('Retry'));
  expect(await screen.findByText('Third')).not.toBeChecked();
  expect(screen.getByText('Rekeyed')).not.toBeChecked();
  expect(screen.getByText('Standard')).toBeChecked();
  await fireEvent.press(screen.getByRole('button', { name: 'Connect' }));
  expect(mockApprove).toHaveBeenCalledWith(proposal, [standard], {
    [standard.id]: [
      VOI_CHAIN_DATA.chainId,
      ALGORAND_MAINNET_CHAIN_DATA.chainId,
    ],
  });
});

it.each([true, false])(
  'keeps latest probe authoritative (older first: %s)',
  async (olderFirst) => {
    jest
      .mocked(MultiAccountWalletService.getAllAccounts)
      .mockResolvedValue([rekeyed]);
    const probe = jest
      .mocked(Keys.getSigningInfo)
      .mockReset()
      .mockRejectedValue(new Error('offline'));
    const screen = await render(view({ proposal }));
    await waitFor(() => expect(screen.getByText('Retry')).toBeTruthy());
    const releases: ((value: ReturnType<typeof signingInfo>) => void)[] = [];
    probe
      .mockImplementationOnce(
        () => new Promise((resolve) => releases.push(resolve))
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => releases.push(resolve))
      )
      .mockResolvedValue(signingInfo(false));
    let node = screen.getByText('Retry');
    while (!node.props.onClick) node = node.parent!;
    await act(async () => {
      node.props.onClick();
      node.props.onClick();
    });
    expect(probe).toHaveBeenCalledTimes(3);
    await screen.rerender(view({ proposal: { ...proposal } }));
    const finish = async (index: number) =>
      act(async () => releases[index](signingInfo(index === 0)));
    await finish(olderFirst ? 0 : 1);
    if (olderFirst) {
      expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
      expect(connectOpacity(screen)).toBe(0.5);
      expect(screen.getByLabelText('Checking signing authority')).toBeTruthy();
    }
    await finish(olderFirst ? 1 : 0);
    expect(screen.queryByText('Rekeyed')).toBeNull();
    expect(screen.queryByLabelText('Checking signing authority')).toBeNull();
  }
);

// TASK-438: while the wallet is locked the connect screen shows only the gate.
// Accounts are not read, probed or mounted until the review sitting covers
// this proposal; Reject needs no auth.
describe('locked wallet (TASK-438)', () => {
  const lockedProposal = {
    ...proposal,
    id: 438,
    pairingTopic: 'pairing-438',
    proposer: {
      metadata: {
        name: 'Locked dApp',
        url: 'https://locked.example',
        description: 'A dApp-written description',
        icons: [],
      },
    },
  };

  beforeEach(() => {
    mockLocked = true;
    mockGrantValid = false;
    jest.mocked(MultiAccountWalletService.getAllAccounts).mockClear();
    jest.mocked(Keys.getSigningInfo).mockClear();
    jest
      .mocked(MultiAccountWalletService.getAllAccounts)
      .mockResolvedValue([standard]);
    jest.mocked(Keys.getSigningInfo).mockResolvedValue({
      canSign: true,
      signingAddress: 'STD',
      isRekeyed: false,
      scheme: 'ed25519' as const,
    } as never);
  });
  afterEach(() => {
    mockLocked = false;
    mockGrantValid = false;
  });

  it('shows only the gate and reads no accounts before review is unlocked', async () => {
    const navigation = navigationStub();
    const screen = await render(
      <SessionProposalScreen
        navigation={navigation as unknown as ScreenProps['navigation']}
        route={
          { key: 'proposal-route', params: { proposal: lockedProposal } } as any
        }
      />
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Unlock to review')).toBeTruthy();
    expect(screen.getByText('Locked dApp')).toBeTruthy();
    expect(screen.getByText('Voi Network, Algorand Mainnet')).toBeTruthy();
    expect(screen.queryByText('Standard')).toBeNull();
    expect(screen.queryByText('A dApp-written description')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
    expect(Keys.getSigningInfo).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByText('Reject'));
    await waitFor(() => expect(navigation.dispatch).toHaveBeenCalled());
    expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
  });

  it('U7 gate lift ensures the proposal is open before loading accounts', async () => {
    const ensure = jest.spyOn(coordinator, 'ensureOpen');
    const props = {
      navigation: navigationStub() as unknown as ScreenProps['navigation'],
      route: {
        key: 'proposal-route',
        params: { proposal: lockedProposal },
      } as ScreenProps['route'],
    };
    const screen = await render(<SessionProposalScreen {...props} />);
    expect(ensure).not.toHaveBeenCalled();
    mockGrantValid = true;
    await screen.rerender(<SessionProposalScreen {...props} />);
    await waitFor(() =>
      expect(ensure).toHaveBeenCalledWith(
        proposalRefFor(lockedProposal),
        undefined
      )
    );
    await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
  });

  it('loads and shows the accounts once the review sitting covers the proposal', async () => {
    mockGrantValid = true;
    const screen = await render(
      <SessionProposalScreen
        navigation={navigationStub() as unknown as ScreenProps['navigation']}
        route={
          { key: 'proposal-route', params: { proposal: lockedProposal } } as any
        }
      />
    );

    await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
    expect(screen.queryByText('Unlock to review')).toBeNull();
    expect(MultiAccountWalletService.getAllAccounts).toHaveBeenCalled();
  });

  it('connects while the app is locked when the review sitting covers the proposal', async () => {
    mockGrantValid = true;
    const screen = await render(
      <SessionProposalScreen
        navigation={navigationStub() as unknown as ScreenProps['navigation']}
        route={
          { key: 'proposal-route', params: { proposal: lockedProposal } } as any
        }
      />
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(mockApprove).toHaveBeenCalled());
    expect(mockApprove.mock.calls[0][0]).toBe(lockedProposal);
  });

  // A hidden test network is never offered: the permissions list it only
  // once "Show test networks" is on.
  it.each([
    [false, 'Networks: Voi Network, Algorand Mainnet'],
    [true, 'Networks: Voi Network, Algorand Mainnet, Algorand Testnet'],
  ])(
    'lists a requested test network only when test networks are shown (%s)',
    async (shown, networks) => {
      setTestNetworksShownResolver(() => shown);
      try {
        mockGrantValid = true;
        const testnetProposal = {
          ...lockedProposal,
          id: 693,
          pairingTopic: 'pairing-testnet',
          optionalNamespaces: {
            algorand: {
              chains: [
                ALGORAND_MAINNET_CHAIN_DATA.chainId,
                'algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe',
              ],
              methods: [],
              events: [],
            },
          },
        };
        const screen = await render(
          <SessionProposalScreen
            navigation={
              navigationStub() as unknown as ScreenProps['navigation']
            }
            route={
              {
                key: 'proposal-route',
                params: { proposal: testnetProposal },
              } as any
            }
          />
        );
        await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
        expect(screen.getByText(networks)).toBeTruthy();
      } finally {
        setTestNetworksShownResolver(() => false);
      }
    }
  );

  // A namespace keyed by CAIP-2 chain (no `chains` array) names its network
  // in the key; the gate and the permissions list show that network only.
  it('shows the network of a chain-keyed namespace on the gate and in the permissions', async () => {
    const keyedProposal = {
      ...lockedProposal,
      id: 606,
      pairingTopic: 'pairing-keyed',
      requiredNamespaces: {
        [VOI_CHAIN_DATA.chainId]: { methods: ['algo_signTxn'], events: [] },
      },
      optionalNamespaces: {},
    };
    const props = {
      navigation: navigationStub() as unknown as ScreenProps['navigation'],
      route: {
        key: 'proposal-route',
        params: { proposal: keyedProposal },
      } as unknown as ScreenProps['route'],
    };
    const screen = await render(<SessionProposalScreen {...props} />);
    expect(screen.getByText('Unlock to review')).toBeTruthy();
    expect(screen.getByText('Voi Network')).toBeTruthy();

    mockGrantValid = true;
    await screen.rerender(<SessionProposalScreen {...props} />);
    await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
    expect(screen.getByText('Networks: Voi Network')).toBeTruthy();
  });
});

type ScreenProps = React.ComponentProps<typeof SessionProposalScreen>;
let coordinator: RequestCoordinator;
let store: HandledStore;
let changeAppState: (state: AppStateStatus) => void;
const answers: {
  recorded: boolean;
  version: number;
  code?: number;
  message?: string;
}[] = [];
const rejectProposalV2 = jest.fn();
const rejectProposalV1 = jest.fn();
const ref = proposalRefFor(proposal);
const v1Request = {
  topic: 'v1-pairing',
  id: 519,
  peerId: 'test-peer',
  chainId: 416001,
  peerMeta: { name: 'v1 dApp', icons: [] },
};
const v1Ref = v1ProposalRefFor(v1Request);
const observe = async (
  requestRef: RequestRef,
  code?: number,
  message?: string
) => {
  const persisted = new HandledStore();
  await persisted.load();
  answers.push({
    recorded: persisted.isHandled(requestRef),
    version: requestRef.version,
    code,
    message,
  });
};

beforeEach(async () => {
  await AsyncStorage.clear();
  answers.length = 0;
  store = new HandledStore();
  coordinator = new RequestCoordinator({
    store,
    transport: {
      rejectRequestV2: async () => {},
      rejectRequestV1: async () => {},
      rejectProposalV2: async (id, topic, error) => {
        await observe(
          { version: 2, kind: 'proposal', id, topic },
          error.code,
          error.message
        );
        await rejectProposalV2(id, topic, error);
      },
      rejectProposalV1: async () => {
        await observe(v1Ref);
        await rejectProposalV1();
      },
    },
  });
  jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
  jest.spyOn(HandledStore, 'getInstance').mockReturnValue(store);
  await coordinator.admit(ref);
  await coordinator.admit(
    proposalRefFor({ ...proposal, id: 438, pairingTopic: 'pairing-438' })
  );
  await coordinator.admit(v1Ref);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, listener) => {
      changeAppState = listener;
      return { remove: jest.fn() };
    });
  mockApprove.mockReset().mockResolvedValue(undefined);
  mockV1Approve.mockReset().mockResolvedValue(undefined);
  mockDirectReject.mockReset().mockResolvedValue(undefined);
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([standard]);
  jest
    .mocked(Keys.getSigningInfo)
    .mockReset()
    .mockResolvedValue({
      canSign: true,
      signingAddress: 'STD',
      isRekeyed: false,
      scheme: 'ed25519' as const,
    });
});
afterEach(async () => {
  await cleanup();
  await act(async () => {});
  coordinator.__resetForTests();
  jest.restoreAllMocks();
});

const mountProposal = async (v1 = false, empty = false) => {
  const navigation = navigationStub();
  const screen = await render(
    <SessionProposalScreen
      navigation={navigation as unknown as ScreenProps['navigation']}
      route={
        {
          key: 'proposal-route',
          params: empty
            ? {}
            : v1
              ? { version: 1, sessionRequest: v1Request }
              : { proposal },
        } as unknown as ScreenProps['route']
      }
    />
  );
  if (!empty && !mockLocked)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
    );
  return { navigation, screen };
};
const pressApprove = async (screen: Awaited<ReturnType<typeof render>>) =>
  fireEvent.press(screen.getByRole('button', { name: 'Connect' }));
const expectAnswer = (reason: Exclude<ExitReason, 'session-ended'>) => {
  expect(answers).toEqual([
    { recorded: true, version: 2, ...EXIT_ANSWERS[reason] },
  ]);
};
const endAgain = async (
  navigation: ReturnType<typeof navigationStub>,
  screen: Awaited<ReturnType<typeof render>>,
  requestRef = ref
) => {
  await act(async () => navigation.leave());
  await screen.unmount();
  await coordinator.settle(requestRef, 'abandoned');
};

it.each([false, true])(
  'DEFECT reject records before answering once (v1: %s)',
  async (v1) => {
    const { navigation, screen } = await mountProposal(v1);
    await fireEvent.press(screen.getByText('Reject'));
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
    if (v1) {
      expect(rejectProposalV1).toHaveBeenCalledTimes(1);
      expect(answers).toEqual([{ recorded: true, version: 1 }]);
    } else {
      expect(rejectProposalV2).toHaveBeenCalledWith(
        proposal.id,
        proposal.pairingTopic,
        { code: 5000, message: 'User rejected.' }
      );
      expectAnswer('declined');
    }
    await endAgain(navigation, screen, v1 ? v1Ref : ref);
    expect(v1 ? rejectProposalV1 : rejectProposalV2).toHaveBeenCalledTimes(1);
    expect(mockDirectReject).not.toHaveBeenCalled();
  }
);

it('DEFECT locked gate rejection uses the coordinator', async () => {
  mockLocked = true;
  try {
    const { navigation, screen } = await mountProposal();
    await fireEvent.press(screen.getByText('Reject'));
    expectAnswer('declined');
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
  } finally {
    mockLocked = false;
  }
});

it('DEFECT already settled rejection still goes back exactly once', async () => {
  const { navigation, screen } = await mountProposal();
  await act(async () => {
    await coordinator.settle(ref, 'declined');
  });
  await fireEvent.press(screen.getByText('Reject'));
  expectAnswer('declined');
  expect(navigation.dispatch).toHaveBeenCalledTimes(1);
});

it.each(['header', 'beforeRemove'])(
  'DEFECT undecided %s answers abandoned once',
  async (exit) => {
    const { navigation, screen } = await mountProposal();
    if (exit === 'header')
      await fireEvent.press(screen.getByText('Header back'));
    else await act(async () => navigation.leave());
    await waitFor(() => expectAnswer('abandoned'));
    await act(async () => navigation.leave());
    await coordinator.settle(ref, 'abandoned');
    expectAnswer('abandoned');
    expect(navigation.dispatch).toHaveBeenCalledTimes(
      exit === 'header' ? 1 : 0
    );
  }
);

it('REGRESSION an unmount alone (an effect replay) never declines the request', async () => {
  const { screen } = await mountProposal();
  await screen.unmount();
  expect(answers).toEqual([]);
  expect(coordinator.isOpen(ref)).toBe(true);
});

it.each([false, true])(
  'DEFECT approval is durable before publish and beforeRemove does not settle (v1: %s)',
  async (v1) => {
    const { navigation, screen } = await mountProposal(v1);
    const recorded: boolean[] = [];
    const approve = v1 ? mockV1Approve : mockApprove;
    approve.mockImplementation(async () => {
      const persisted = new HandledStore();
      await persisted.load();
      recorded.push(persisted.isHandled(v1 ? v1Ref : ref));
    });
    const settle = jest.spyOn(coordinator, 'settle');
    navigation.dispatch.mockImplementation((thunk) => {
      navigation.leave();
      return thunk({ key: 'proposal-stack' } as NavigationState);
    });
    await pressApprove(screen);
    expect(recorded).toEqual([true]);
    expect(navigation.dispatch).toHaveBeenCalledWith(expect.any(Function));
    // Success shows no alert beside the result.
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(shownResult).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    await screen.unmount();
    expect(settle).not.toHaveBeenCalled();
    expect(answers).toEqual([]);
  }
);

it('DEFECT approval of a ref already closed by expiry never publishes', async () => {
  // Isolate decide(false) from the external expiry listener. Admission must
  // finish while open; a proposal closed before mount now leaves on admission.
  jest.spyOn(coordinator, 'subscribe').mockReturnValue(() => {});
  const { navigation, screen } = await mountProposal();
  await coordinator.settle(ref, 'expired');
  await pressApprove(screen);
  expect(mockApprove).not.toHaveBeenCalled();
  expectOnlyResult('Request ended', 'Request expired. Try again in the dApp.');
  expect(navigation.dispatch).toHaveBeenCalledTimes(1);
  // The result is shown before the review leaves.
  expect(shownResult.mock.invocationCallOrder[0]).toBeLessThan(
    navigation.dispatch.mock.invocationCallOrder[0]
  );
  await endAgain(navigation, screen);
  expectAnswer('expired');
});

it('DEFECT failed decision write leaves approval retryable', async () => {
  const { navigation, screen } = await mountProposal();
  jest
    .mocked(AsyncStorage.setItem)
    .mockRejectedValueOnce(new Error('storage unavailable'));
  await pressApprove(screen);
  expect(mockApprove).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    'Error',
    'Could not record your approval. Try again.'
  );
  expect(navigation.dispatch).not.toHaveBeenCalled();
  expect(coordinator.isOpen(ref)).toBe(true);
  expect(store.isHandled(ref)).toBe(false);
  await pressApprove(screen);
  expect(mockApprove).toHaveBeenCalledTimes(1);
  expect(navigation.dispatch).toHaveBeenCalledWith(expect.any(Function));
  expect(answers).toEqual([]);
});

it.each([false, true])(
  'DEFECT approval failures answer once and close (v1: %s)',
  async (v1) => {
    const { navigation, screen } = await mountProposal(v1);
    (v1 ? mockV1Approve : mockApprove).mockRejectedValue(
      new Error('No signable accounts available')
    );
    await pressApprove(screen);
    expectOnlyResult(
      "Couldn't connect",
      'None of the selected accounts can connect on the networks this dApp asked for. Nothing was shared with it.'
    );
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
    if (v1) expect(answers).toEqual([{ recorded: true, version: 1 }]);
    else expectAnswer('unsupported-accounts');
    await endAgain(navigation, screen, v1 ? v1Ref : ref);
    expect(v1 ? rejectProposalV1 : rejectProposalV2).toHaveBeenCalledTimes(1);
  }
);

it.each([
  [
    new Error('relay unavailable'),
    'load-failed',
    "Couldn't connect",
    'The connection could not be completed. Try again in the dApp.',
  ],
  [
    new WalletConnectRestartRequiredError(),
    'load-failed',
    "Couldn't connect",
    'Restart the app to connect to dApps again.',
  ],
  // The service already answered the dApp for an unsupported chain.
  [
    new WalletConnectUnsupportedChainError(),
    null,
    'Network not supported',
    "This dApp asked to connect on a network Voi Wallet doesn't support. Nothing was shared with it.",
  ],
] as const)(
  'DEFECT approval throw %s closes with correct answer and fixed copy',
  async (error, reason, title, message) => {
    const { navigation, screen } = await mountProposal();
    mockApprove.mockRejectedValue(error);
    await pressApprove(screen);
    expectOnlyResult(title, message);
    if (Object.getPrototypeOf(error) === Error.prototype)
      expect(JSON.stringify(shownResult.mock.calls)).not.toContain(
        error.message
      );
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
    await endAgain(navigation, screen);
    if (reason) expectAnswer(reason);
    else expect(answers).toEqual([]);
  }
);

it('DEFECT background closes and shows its result once; inactive keeps request open', async () => {
  const { navigation, screen } = await mountProposal();
  await act(async () => changeAppState('inactive'));
  expect(answers).toEqual([]);
  expect(coordinator.isOpen(ref)).toBe(true);
  expect(navigation.dispatch).not.toHaveBeenCalled();
  await act(async () => changeAppState('background'));
  await waitFor(() => expectAnswer('background'));
  expect(navigation.dispatch).toHaveBeenCalledTimes(1);
  expectOnlyResult('Request closed', 'Try again in the dApp.');
  expect(shownResult.mock.invocationCallOrder[0]).toBeLessThan(
    navigation.dispatch.mock.invocationCallOrder[0]
  );
  await endAgain(navigation, screen);
  expectAnswer('background');
});

it('DEFECT account load failure answers load-failed and closes', async () => {
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockRejectedValue(new Error('offline'));
  const navigation = navigationStub();
  const screen = await render(
    <SessionProposalScreen
      navigation={navigation as unknown as ScreenProps['navigation']}
      route={
        {
          key: 'proposal-route',
          params: { proposal },
        } as unknown as ScreenProps['route']
      }
    />
  );
  await waitFor(() => expect(navigation.dispatch).toHaveBeenCalledTimes(1));
  expectOnlyResult(
    "Couldn't load accounts",
    'Nothing was shared with the dApp. Try again in the dApp.'
  );
  await waitFor(() => expectAnswer('load-failed'));
  await endAgain(navigation, screen);
  expectAnswer('load-failed');
});

describe('a proposal for networks the wallet does not offer', () => {
  const BETANET = 'algorand:mFgazF-2uRS1tMiL9dsj01hJGySEmPN2';
  const mount = (params: object) => {
    const navigation = navigationStub();
    return render(
      <SessionProposalScreen
        navigation={navigation as unknown as ScreenProps['navigation']}
        route={
          { key: 'proposal-route', params } as unknown as ScreenProps['route']
        }
      />
    ).then((screen) => ({ navigation, screen }));
  };

  it('answers unsupported-chain once, silently, without accounts or Connect', async () => {
    const betanetOnly = {
      ...proposal,
      requiredNamespaces: {},
      optionalNamespaces: {
        algorand: { chains: [BETANET], methods: [], events: [] },
      },
    };
    jest.mocked(MultiAccountWalletService.getAllAccounts).mockClear();
    const settle = jest.spyOn(coordinator, 'settle');
    const { navigation, screen } = await mount({ proposal: betanetOnly });
    await waitFor(() => expectAnswer('unsupported-chain'));
    expect(settle).toHaveBeenCalledWith(ref, 'unsupported-chain');
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    expect(screen.queryByText('Standard')).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(Toast.show).not.toHaveBeenCalled();
    expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
    expect(mockApprove).not.toHaveBeenCalled();
    await endAgain(navigation, screen);
    expectAnswer('unsupported-chain');
  });

  it('still loads a proposal with one supported and one unsupported optional chain', async () => {
    const mixed = {
      ...proposal,
      requiredNamespaces: {},
      optionalNamespaces: {
        algorand: {
          chains: [BETANET, VOI_CHAIN_DATA.chainId],
          methods: [],
          events: [],
        },
      },
    };
    const { navigation, screen } = await mount({ proposal: mixed });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
    );
    expect(screen.getByText('Standard')).toBeTruthy();
    expect(screen.getByText('Networks: Voi Network')).toBeTruthy();
    expect(answers).toEqual([]);
    expect(navigation.dispatch).not.toHaveBeenCalled();
  });

  it('lists no supported network on the locked gate', async () => {
    mockLocked = true;
    try {
      const { screen } = await mount({
        proposal: {
          ...proposal,
          requiredNamespaces: {},
          optionalNamespaces: {
            algorand: { chains: [BETANET], methods: [], events: [] },
          },
        },
      });
      expect(screen.getByText('Unlock to review')).toBeTruthy();
      expect(screen.getByText('Unknown')).toBeTruthy();
      expect(screen.queryByText(/Voi Network/)).toBeNull();
      expect(answers).toEqual([]);
    } finally {
      mockLocked = false;
    }
  });

  it('lists the offered networks for a proposal that names no chain', async () => {
    const { screen } = await mount({
      proposal: {
        ...proposal,
        requiredNamespaces: {},
        optionalNamespaces: {},
      },
    });
    await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
    expect(
      screen.getByText('Networks: Voi Network, Algorand Mainnet')
    ).toBeTruthy();
  });

  describe('with unsupported networks allowed', () => {
    const OTHER_UNIDENTIFIED = 'algorand:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const withOptionalChains = (chains: string[]) => ({
      ...proposal,
      requiredNamespaces: {},
      optionalNamespaces: { algorand: { chains, methods: [], events: [] } },
    });
    beforeEach(() => {
      mockAllowUnsupported = true;
    });
    afterEach(() => {
      mockAllowUnsupported = false;
      mockLocked = false;
      mockGrantValid = false;
    });

    it('lists a hidden test network and an unidentified chain the connection will include', async () => {
      const { screen } = await mount({
        proposal: withOptionalChains([
          VOI_CHAIN_DATA.chainId,
          'algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe',
          BETANET,
        ]),
      });
      await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
      expect(
        screen.getByText(`Networks: Voi Network, Algorand Testnet, ${BETANET}`)
      ).toBeTruthy();
    });

    it('names an unidentified chain-keyed namespace by its id on the gate and in the permissions', async () => {
      const keyedProposal = {
        ...proposal,
        requiredNamespaces: {},
        optionalNamespaces: {
          [BETANET]: { methods: ['algo_signTxn'], events: [] },
        },
      };
      const props = {
        navigation: navigationStub() as unknown as ScreenProps['navigation'],
        route: {
          key: 'proposal-route',
          params: { proposal: keyedProposal },
        } as unknown as ScreenProps['route'],
      };
      mockLocked = true;
      const screen = await render(<SessionProposalScreen {...props} />);
      expect(screen.getByText('Unlock to review')).toBeTruthy();
      expect(screen.getByText(BETANET)).toBeTruthy();

      mockGrantValid = true;
      await screen.rerender(<SessionProposalScreen {...props} />);
      await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
      expect(screen.getByText(`Networks: ${BETANET}`)).toBeTruthy();
    });

    it('drops direction overrides and zero-width characters from an unidentified chain id', async () => {
      const { screen } = await mount({
        proposal: withOptionalChains([
          VOI_CHAIN_DATA.chainId,
          'algorand:mFga\u202ezF-2u\u200bRS1t',
        ]),
      });
      await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
      expect(
        screen.getByText('Networks: Voi Network, algorand:mFga zF-2uRS1t')
      ).toBeTruthy();
      expect(screen.queryByText(/[\u202e\u200b]/)).toBeNull();
    });

    it('leaves out a chain of another namespace', async () => {
      const { screen } = await mount({
        proposal: {
          ...withOptionalChains([VOI_CHAIN_DATA.chainId]),
          optionalNamespaces: {
            algorand: {
              chains: [VOI_CHAIN_DATA.chainId],
              methods: [],
              events: [],
            },
            eip155: { chains: ['eip155:1'], methods: [], events: [] },
          },
        },
      });
      await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
      expect(screen.getByText('Networks: Voi Network')).toBeTruthy();
    });

    it('says which chains an account connects on when it is not eligible on all of them', async () => {
      jest
        .mocked(MultiAccountWalletService.getAllAccounts)
        .mockResolvedValue([rekeyed, standard]);
      // The rekeyed account signs on Voi; the standard one only where its
      // signing authority can't be checked.
      jest.mocked(Keys.getSigningInfo).mockImplementation(async (address) => ({
        ...signingInfo(address === 'RK'),
        signingAddress: address,
      }));
      const { screen } = await mount({
        proposal: withOptionalChains([
          VOI_CHAIN_DATA.chainId,
          BETANET,
          OTHER_UNIDENTIFIED,
        ]),
      });
      await waitFor(() => expect(screen.getByText('Rekeyed')).toBeTruthy());
      expect(screen.getByText('Only on Voi Network')).toBeTruthy();
      expect(
        screen.getByText(`Only on ${BETANET}, ${OTHER_UNIDENTIFIED}`)
      ).toBeTruthy();
    });
  });
});

it.each(['expired', 'session-ended'] as const)(
  'DEFECT coordinator %s closes shown proposal once',
  async (reason) => {
    const { navigation, screen } = await mountProposal();
    await act(async () => {
      await coordinator.settle(ref, reason);
    });
    expectOnlyResult(
      'Request ended',
      reason === 'expired'
        ? 'Request expired. Try again in the dApp.'
        : 'Connection ended. Reconnect in the dApp.'
    );
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
    await endAgain(navigation, screen);
    if (reason === 'expired') expectAnswer('expired');
    else expect(answers).toEqual([]);
  }
);

it('REGRESSION missing proposal has no answer on any exit', async () => {
  const { navigation, screen } = await mountProposal(false, true);
  await fireEvent.press(screen.getByText('Header back'));
  await act(async () => changeAppState('background'));
  await act(async () => navigation.leave());
  await screen.unmount();
  expect(answers).toEqual([]);
  expect(navigation.dispatch).toHaveBeenCalledTimes(1);
});

it('REGRESSION equivalent proposal route params keep the request open', async () => {
  const { navigation, screen } = await mountProposal();
  await screen.rerender(
    <SessionProposalScreen
      navigation={navigation as unknown as ScreenProps['navigation']}
      route={
        {
          key: 'proposal-route',
          params: { proposal: { ...proposal } },
        } as unknown as ScreenProps['route']
      }
    />
  );
  expect(coordinator.isOpen(ref)).toBe(true);
  expect(answers).toEqual([]);
});

it('REGRESSION any coordinator closure owns subsequent removal', async () => {
  const { navigation, screen } = await mountProposal();
  await act(async () => {
    await coordinator.settle(ref, 'load-failed');
  });
  const settle = jest.spyOn(coordinator, 'settle');
  await act(async () => navigation.leave());
  await screen.unmount();
  expect(settle).not.toHaveBeenCalled();
  expectAnswer('load-failed');
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(navigation.dispatch).not.toHaveBeenCalled();
});

it.each([false, true])(
  'DEFECT scoped pop failure after successful approval sends no failure or back (v1: %s)',
  async (v1) => {
    const { navigation, screen } = await mountProposal(v1);
    navigation.dispatch.mockImplementationOnce(() => {
      throw new Error('navigation failed');
    });
    await pressApprove(screen);
    expect(v1 ? mockV1Approve : mockApprove).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith('Error', 'navigation failed');
    // Approved: no result describes this, so the alert stays.
    expect(shownResult).not.toHaveBeenCalled();
    expect(answers).toEqual([]);
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
  }
);

it.each(['expired', 'handled', 'unavailable'] as const)(
  'U6 proposal admission %s leaves before loading accounts',
  async (ending) => {
    jest.spyOn(coordinator, 'ensureOpen').mockResolvedValueOnce(ending);
    jest.mocked(MultiAccountWalletService.getAllAccounts).mockClear();
    const navigation = navigationStub();
    await render(
      <SessionProposalScreen
        navigation={navigation as unknown as ScreenProps['navigation']}
        route={
          {
            key: 'proposal-route',
            params: { proposal },
          } as unknown as ScreenProps['route']
        }
      />
    );
    await waitFor(() => expect(navigation.dispatch).toHaveBeenCalledTimes(1));
    expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
    expect(Toast.show).not.toHaveBeenCalled();
    if (ending === 'unavailable') {
      expect(shownResult).not.toHaveBeenCalled();
      expect(Alert.alert).not.toHaveBeenCalled();
    } else
      expectOnlyResult(
        'Request ended',
        ending === 'expired'
          ? 'Request expired. Try again in the dApp.'
          : 'Request already handled. Check the dApp before you try again.'
      );
  }
);

it('U6 expired proposal delivered after its deadline never reads accounts', async () => {
  const navigation = navigationStub();
  const late = {
    ...proposal,
    id: 600,
    expiryTimestamp: Math.floor(Date.now() / 1000) - 1,
  };
  jest.mocked(MultiAccountWalletService.getAllAccounts).mockClear();
  await render(
    <SessionProposalScreen
      navigation={navigation as unknown as ScreenProps['navigation']}
      route={
        {
          key: 'proposal-route',
          params: { proposal: late },
        } as unknown as ScreenProps['route']
      }
    />
  );
  await waitFor(() => expect(navigation.dispatch).toHaveBeenCalledTimes(1));
  expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
  expectOnlyResult('Request ended', 'Request expired. Try again in the dApp.');
});

it.each(['background', 'second tap'] as const)(
  'U6 proposal approval in flight ignores %s',
  async (event) => {
    const { screen, navigation } = await mountProposal();
    let finish!: (won: boolean) => void;
    const decide = jest.spyOn(coordinator, 'decide').mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        })
    );
    let button = screen.getByRole('button', { name: 'Connect' });
    while (!button.props.onClick) button = button.parent!;
    const approve = button.props.onClick as () => void;
    await act(async () => {
      approve();
      if (event === 'second tap') approve();
    });
    if (event === 'background')
      await act(async () => changeAppState('background'));
    expect(decide).toHaveBeenCalledTimes(1);
    expect(answers).toEqual([]);
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(navigation.dispatch).not.toHaveBeenCalled();
    await act(async () => {
      finish(true);
    });
    expect(mockApprove).toHaveBeenCalledTimes(1);
  }
);

// The route screen scopes its navigation to its own route: once that route is
// gone, leaving through the header dispatches nothing.
it('scopes its navigation to the screen route key', async () => {
  jest.mocked(MultiAccountWalletService.getAllAccounts).mockResolvedValue([]);
  const navigation = navigationStub();
  navigation.getState = () => ({ routes: [] });
  const screen = await render(
    <SessionProposalScreen
      navigation={navigation as unknown as ScreenProps['navigation']}
      route={{ key: 'proposal-route', params: { proposal } } as any}
    />
  );
  await fireEvent.press(screen.getByText('Header back'));
  expect(navigation.dispatch).not.toHaveBeenCalled();
});

describe("the connect review shows the dApp's name and URL as safe text", () => {
  it('drops invisible characters and line breaks a dApp puts in its name and URL', async () => {
    jest
      .mocked(MultiAccountWalletService.getAllAccounts)
      .mockResolvedValue([standard]);
    const named = {
      ...proposal,
      proposer: {
        metadata: {
          name: 'Test\u200b\u200bDapp\u2028Line2\ufeff',
          url: 'https://exa\u200bmple.com\u202e',
          icons: [],
        },
      },
    };
    const navigation = navigationStub();
    const screen = await render(
      <SessionProposalScreen
        navigation={navigation as unknown as ScreenProps['navigation']}
        route={
          {
            key: 'proposal-route',
            params: { proposal: named },
          } as unknown as ScreenProps['route']
        }
      />
    );
    await waitFor(() =>
      expect(screen.getByText('TestDapp Line2')).toBeTruthy()
    );
    expect(screen.getByText('https://example.com')).toBeTruthy();
    expect(screen.queryByText(/[\u200b\u2028\ufeff\u202e]/)).toBeNull();
  });
});

it('draws Reject in the body text colour, not the muted one that reads as disabled', async () => {
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([standard]);
  const navigation = navigationStub();
  const screen = await render(
    <SessionProposalScreen
      navigation={navigation as unknown as ScreenProps['navigation']}
      route={
        {
          key: 'proposal-route',
          params: { proposal },
        } as unknown as ScreenProps['route']
      }
    />
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy()
  );
  const { lightTheme } = require('@/constants/themes');
  expect(StyleSheet.flatten(screen.getByText('Reject').props.style).color).toBe(
    lightTheme.colors.text
  );
});

describe('the button bar', () => {
  const renderBar = async (fontScale: number) => {
    mockFontScale = fontScale;
    jest
      .mocked(MultiAccountWalletService.getAllAccounts)
      .mockResolvedValue([standard]);
    jest
      .mocked(Keys.getSigningInfo)
      .mockReset()
      .mockResolvedValue(signingInfo(true));
    const screen = await render(view({ proposal }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
    );
    const labels = [screen.getByText('Reject'), screen.getByText('Connect')];
    const buttons = labels.map((label) => label.parent!);
    const row = buttons[0].parent!;
    expect(row.children).toEqual(buttons);
    return {
      labels,
      row: StyleSheet.flatten(row.props.style),
      buttons: buttons.map((button) => StyleSheet.flatten(button.props.style)),
    };
  };

  it('is one line of equal columns at the default text size', async () => {
    const { row, buttons } = await renderBar(1);

    expect(row).not.toHaveProperty('flexWrap');
    for (const button of buttons) {
      expect(button).toMatchObject({ flexGrow: 1, width: 0, minHeight: 48 });
      expect(button).not.toHaveProperty('flex');
      expect(button).not.toHaveProperty('height');
      expect(button).not.toHaveProperty('paddingVertical');
      expect(button).not.toHaveProperty('paddingHorizontal');
    }
  });

  it('wraps, and each button grows to fit its label, at large text', async () => {
    const { labels, row, buttons } = await renderBar(3.571);

    expect(row).toMatchObject({ flexWrap: 'wrap', rowGap: 8 });
    for (const button of buttons) {
      expect(button).toMatchObject({
        flexGrow: 1,
        flexBasis: 'auto',
        minHeight: 48,
        paddingVertical: 8,
        paddingHorizontal: 8,
      });
      expect(button).not.toHaveProperty('flex');
      expect(button).not.toHaveProperty('height');
      expect(button).not.toHaveProperty('width');
    }
    for (const label of labels) {
      expect(StyleSheet.flatten(label.props.style).textAlign).toBe('center');
    }
  });

  it.each([
    [1, undefined, undefined],
    [3.571, 'wrap', 'auto'],
  ])(
    'at font scale %s the accounts header has flexWrap %s',
    async (fontScale, flexWrap, marginLeft) => {
      mockFontScale = fontScale;
      jest
        .mocked(MultiAccountWalletService.getAllAccounts)
        .mockResolvedValue([standard]);
      jest
        .mocked(Keys.getSigningInfo)
        .mockReset()
        .mockResolvedValue(signingInfo(true));
      const screen = await render(view({ proposal }));
      const button = (await screen.findByText(/^(Des|S)elect All$/)).parent!;
      const title = screen.getByText('Accounts to Connect');

      expect(button.parent).toBe(title.parent);
      const header = StyleSheet.flatten(title.parent!.props.style);
      expect(header.flexWrap).toBe(flexWrap);
      expect(StyleSheet.flatten(button.props.style).marginLeft).toBe(
        marginLeft
      );
      expect(StyleSheet.flatten(title.props.style).flexBasis).toBe(
        flexWrap && 'auto'
      );
    }
  );

  it('keeps the Connect label laid out under the indicator while probing', async () => {
    jest
      .mocked(MultiAccountWalletService.getAllAccounts)
      .mockResolvedValue([standard]);
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest
      .mocked(Keys.getSigningInfo)
      .mockReset()
      .mockImplementation(async () => {
        await released;
        return signingInfo(true);
      });
    const screen = await render(view({ proposal }));
    const connect = () => screen.getByRole('button', { name: 'Connect' });
    const indicators = () =>
      connect().queryAll((node) => node.type === 'ActivityIndicator');
    const labelOpacity = () =>
      StyleSheet.flatten(within(connect()).getByText('Connect').props.style)
        .opacity;

    expect(connect()).toBeDisabled();
    expect(labelOpacity()).toBe(0);
    expect(indicators()).toHaveLength(1);
    // Over the label, not beside it: it takes no space of its own.
    expect(StyleSheet.flatten(indicators()[0].props.style)).toMatchObject(
      StyleSheet.absoluteFill
    );

    await act(async () => release());
    await waitFor(() => expect(connect()).toBeEnabled());
    expect(labelOpacity()).toBeUndefined();
    expect(indicators()).toHaveLength(0);
  });
});

describe("the connect review shows the dApp's description as safe text", () => {
  const renderWithDescription = async (description: string) => {
    jest
      .mocked(MultiAccountWalletService.getAllAccounts)
      .mockResolvedValue([standard]);
    const described = {
      ...proposal,
      proposer: {
        metadata: {
          name: 'Described Dapp',
          url: 'https://described.example',
          description,
          icons: [],
        },
      },
    };
    const navigation = navigationStub();
    const screen = await render(
      <SessionProposalScreen
        navigation={navigation as unknown as ScreenProps['navigation']}
        route={
          {
            key: 'proposal-route',
            params: { proposal: described },
          } as unknown as ScreenProps['route']
        }
      />
    );
    await waitFor(() =>
      expect(screen.getByText('Described Dapp')).toBeTruthy()
    );
    return screen;
  };

  it('drops invisible characters and line breaks a dApp puts in its description', async () => {
    const screen = await renderWithDescription(
      'Desc\u2028with\u200bhidden\u202etext'
    );
    expect(screen.getByText('Desc withhidden text')).toBeTruthy();
    expect(screen.queryByText(/[\u200b\u2028\u202e]/)).toBeNull();
  });

  it('shows the no-description fallback for a description of only invisible characters', async () => {
    const screen = await renderWithDescription('\u200b\ufeff\u202e');
    expect(screen.getByText('No description provided')).toBeTruthy();
  });
});

describe('a dApp that sends a non-string name or URL', () => {
  it('shows the fallback name and no URL instead of crashing the review', async () => {
    jest
      .mocked(MultiAccountWalletService.getAllAccounts)
      .mockResolvedValue([standard]);
    const odd = {
      ...proposal,
      proposer: { metadata: { name: 42, url: 7, icons: [] } },
    };
    const navigation = navigationStub();
    const screen = await render(
      <SessionProposalScreen
        navigation={navigation as unknown as ScreenProps['navigation']}
        route={
          {
            key: 'proposal-route',
            params: { proposal: odd },
          } as unknown as ScreenProps['route']
        }
      />
    );
    await waitFor(() => expect(screen.getByText('Unknown dApp')).toBeTruthy());
    expect(screen.queryByText('7')).toBeNull();
  });
});

describe('Verify verdict on the connect review', () => {
  const claimed = 'https://good.example';
  const verify = (
    validation: 'VALID' | 'INVALID' | 'UNKNOWN',
    origin: string,
    isScam = false
  ) => ({ validation, origin, isScam });
  const verifiedProposal = (verdict?: object, id = proposal.id) => ({
    ...proposal,
    id,
    proposer: {
      metadata: { name: 'Verify dApp', url: claimed, icons: [] },
    },
    ...(verdict ? { verify: verdict } : {}),
  });
  const MISMATCH_TITLE = "Website doesn't match";
  const SCAM_TITLE = 'Reported as a scam';
  const ACKNOWLEDGE = 'Connect to a site reported as a scam anyway';
  // Waits until the accounts are read and the probe has settled.
  const settled = async (screen: Awaited<ReturnType<typeof render>>) => {
    await waitFor(() => expect(screen.getByText('Standard')).toBeTruthy());
    await waitFor(() =>
      expect(screen.queryByLabelText('Checking signing authority')).toBeNull()
    );
  };
  const mount = async (params: object) => {
    const props = {
      navigation: navigationStub() as unknown as ScreenProps['navigation'],
      route: { key: 'proposal-route', params } as ScreenProps['route'],
    };
    const screen = await render(<SessionProposalScreen {...props} />);
    await settled(screen);
    return { screen, props };
  };
  const connect = (screen: Awaited<ReturnType<typeof render>>) =>
    screen.getByRole('button', { name: 'Connect' });
  // Calls Connect's press handler directly, past the disabled touchable, so
  // the check inside the approval path is exercised on its own.
  const pressPastDisabled = async (
    screen: Awaited<ReturnType<typeof render>>
  ) => {
    let node = connect(screen);
    while (!node.props.onClick) node = node.parent!;
    await act(async () => {
      await node.props.onClick();
    });
  };
  const titleColor = (
    screen: Awaited<ReturnType<typeof render>>,
    title: string
  ) => StyleSheet.flatten(screen.getByText(title).props.style).color;

  it.each(['Reject', 'Connect'])(
    'keeps the glass review and routes %s',
    async (action) => {
      const shown = verifiedProposal(verify('VALID', claimed));
      jest
        .mocked(MultiAccountWalletService.getAllAccounts)
        .mockResolvedValue([standard, rekeyed]);
      const { screen } = await mount({ proposal: shown });
      for (const label of [
        'Verify dApp',
        claimed,
        'Domain verified',
        'Networks: Voi Network, Algorand Mainnet',
        'Standard',
        'Rekeyed',
        'Deselect All',
      ]) {
        expect(screen.getByText(label)).toBeVisible();
      }
      const actions = screen.getAllByText(/^(Reject|Connect)$/);
      expect(actions.map((node) => node.props.children)).toEqual([
        'Reject',
        'Connect',
      ]);
      await fireEvent.press(screen.getByText(action));
      if (action === 'Connect') {
        expect(mockApprove).toHaveBeenCalledWith(shown, [standard, rekeyed], {
          [standard.id]: [
            VOI_CHAIN_DATA.chainId,
            ALGORAND_MAINNET_CHAIN_DATA.chainId,
          ],
          [rekeyed.id]: [
            VOI_CHAIN_DATA.chainId,
            ALGORAND_MAINNET_CHAIN_DATA.chainId,
          ],
        });
        expect(answers).toHaveLength(0);
      } else {
        expectAnswer('declined');
        expect(mockApprove).not.toHaveBeenCalled();
      }
      expect(
        StyleSheet.flatten(screen.getByText(claimed).props.style).fontSize
      ).toBeGreaterThanOrEqual(16);
    }
  );

  it('shows "Domain verified" for a VALID proposal and no card', async () => {
    const { screen } = await mount({
      proposal: verifiedProposal(verify('VALID', claimed)),
    });
    expect(screen.getByText('Domain verified')).toBeTruthy();
    expect(screen.queryByText(MISMATCH_TITLE)).toBeNull();
    expect(screen.queryByText(SCAM_TITLE)).toBeNull();
    expect(connect(screen)).toBeEnabled();
  });

  it.each([
    ['UNKNOWN', verify('UNKNOWN', claimed)],
    ['missing', undefined],
  ])(
    'shows nothing for a %s verdict and leaves Connect enabled',
    async (_name, verdict) => {
      const { screen } = await mount({ proposal: verifiedProposal(verdict) });
      expect(screen.queryByText('Domain verified')).toBeNull();
      expect(screen.queryByText(MISMATCH_TITLE)).toBeNull();
      expect(screen.queryByText(SCAM_TITLE)).toBeNull();
      expect(connect(screen)).toBeEnabled();
    }
  );

  it('shows the mismatch card naming both websites for INVALID and still connects', async () => {
    const shown = verifiedProposal(verify('INVALID', 'https://evil.example'));
    const { screen } = await mount({ proposal: shown });
    expect(screen.getByText(MISMATCH_TITLE)).toBeTruthy();
    expect(
      screen.getByText(
        'This request came from https://evil.example, not https://good.example. Connect only if you expected this.'
      )
    ).toBeTruthy();
    expect(screen.queryByText('Domain verified')).toBeNull();
    expect(screen.queryByText(SCAM_TITLE)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(connect(screen)).toBeEnabled();
    await fireEvent.press(connect(screen));
    await waitFor(() => expect(mockApprove).toHaveBeenCalledTimes(1));
    expect(mockApprove.mock.calls[0][0]).toBe(shown);
  });

  it('says the request could not be confirmed when INVALID names the same website', async () => {
    const { screen } = await mount({
      proposal: verifiedProposal(verify('INVALID', claimed)),
    });
    expect(
      screen.getByText(
        "WalletConnect couldn't confirm this request came from https://good.example. Connect only if you expected this."
      )
    ).toBeTruthy();
  });

  it('blocks Connect on a scam report until the risk is acknowledged', async () => {
    const shown = verifiedProposal(
      verify('INVALID', 'https://evil.example', true)
    );
    const { screen } = await mount({ proposal: shown });
    expect(screen.getByText(SCAM_TITLE)).toBeTruthy();
    expect(
      screen.getByText(
        'WalletConnect Verify lists https://evil.example as a known scam or phishing site. A connected dApp can ask you to sign transactions that empty your accounts.'
      )
    ).toBeTruthy();
    expect(screen.queryByText(MISMATCH_TITLE)).toBeNull();
    const box = screen.getByRole('checkbox', { name: ACKNOWLEDGE });
    expect(box).not.toBeChecked();
    expect(connect(screen)).toBeDisabled();
    expect(screen.getByText('Reject')).toBeEnabled();
    await pressPastDisabled(screen);
    expect(mockApprove).not.toHaveBeenCalled();

    await fireEvent.press(box);
    expect(screen.getByRole('checkbox', { name: ACKNOWLEDGE })).toBeChecked();
    expect(connect(screen)).toBeEnabled();
    await fireEvent.press(connect(screen));
    await waitFor(() => expect(mockApprove).toHaveBeenCalledTimes(1));
    expect(mockApprove.mock.calls[0][0]).toBe(shown);
  });

  it('shows only the scam card for a VALID proposal reported as a scam', async () => {
    const { screen } = await mount({
      proposal: verifiedProposal(verify('VALID', claimed, true)),
    });
    expect(screen.getByText(SCAM_TITLE)).toBeTruthy();
    expect(
      screen.getByText(
        'WalletConnect Verify lists https://good.example as a known scam or phishing site. A connected dApp can ask you to sign transactions that empty your accounts.'
      )
    ).toBeTruthy();
    expect(screen.queryByText('Domain verified')).toBeNull();
    expect(screen.queryByText(MISMATCH_TITLE)).toBeNull();
    expect(connect(screen)).toBeDisabled();
  });

  it('starts unticked again when the review moves to a different proposal', async () => {
    const { screen, props } = await mount({
      proposal: verifiedProposal(
        verify('INVALID', 'https://evil.example', true)
      ),
    });
    await fireEvent.press(screen.getByRole('checkbox', { name: ACKNOWLEDGE }));
    expect(connect(screen)).toBeEnabled();

    await screen.rerender(
      <SessionProposalScreen
        {...props}
        route={
          {
            key: 'proposal-route',
            params: {
              proposal: verifiedProposal(
                verify('INVALID', 'https://evil.example', true),
                7462
              ),
            },
          } as ScreenProps['route']
        }
      />
    );
    await settled(screen);
    expect(
      screen.getByRole('checkbox', { name: ACKNOWLEDGE })
    ).not.toBeChecked();
    expect(connect(screen)).toBeDisabled();
    await pressPastDisabled(screen);
    expect(mockApprove).not.toHaveBeenCalled();
  });

  it('starts unticked again when the lock gate replaces the review and it is shown again', async () => {
    const { screen, props } = await mount({
      proposal: verifiedProposal(
        verify('INVALID', 'https://evil.example', true)
      ),
    });
    await fireEvent.press(screen.getByRole('checkbox', { name: ACKNOWLEDGE }));
    expect(connect(screen)).toBeEnabled();
    try {
      mockLocked = true;
      await screen.rerender(<SessionProposalScreen {...props} />);
      expect(screen.getByText('Unlock to review')).toBeTruthy();
      expect(screen.queryByRole('checkbox')).toBeNull();
    } finally {
      mockLocked = false;
    }
    await screen.rerender(<SessionProposalScreen {...props} />);
    await settled(screen);
    expect(
      screen.getByRole('checkbox', { name: ACKNOWLEDGE })
    ).not.toBeChecked();
    expect(connect(screen)).toBeDisabled();
  });

  it('draws the scam title in the error colour and the mismatch title in the warning colour', async () => {
    const { lightTheme } = require('@/constants/themes');
    const scam = await mount({
      proposal: verifiedProposal(verify('UNKNOWN', claimed, true)),
    });
    expect(titleColor(scam.screen, SCAM_TITLE)).toBe(lightTheme.colors.error);
    await cleanup();
    const mismatch = await mount({
      proposal: verifiedProposal(verify('INVALID', 'https://evil.example')),
    });
    expect(titleColor(mismatch.screen, MISMATCH_TITLE)).toBe(
      lightTheme.colors.warning
    );
  });

  it('shows nothing on a v1 connect review', async () => {
    const navigation = navigationStub();
    const screen = await render(
      <SessionProposalScreen
        navigation={navigation as unknown as ScreenProps['navigation']}
        route={
          {
            key: 'proposal-route',
            params: {
              version: 1,
              sessionRequest: {
                ...v1Request,
                peerMeta: { name: 'v1 dApp', url: claimed, icons: [] },
                verify: verify('INVALID', 'https://evil.example', true),
              },
            },
          } as unknown as ScreenProps['route']
        }
      />
    );
    await waitFor(() => expect(connect(screen)).toBeEnabled());
    expect(screen.queryByText('Domain verified')).toBeNull();
    expect(screen.queryByText(MISMATCH_TITLE)).toBeNull();
    expect(screen.queryByText(SCAM_TITLE)).toBeNull();
  });
});
