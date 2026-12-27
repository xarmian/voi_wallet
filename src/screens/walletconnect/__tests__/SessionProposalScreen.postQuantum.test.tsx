/**
 * Connecting post-quantum accounts: the note under an account that signs
 * with a post-quantum key, and the one-time warning when one is selected.
 * Cancel sends and records nothing; Continue records the acknowledgement and
 * connects with the account. An ed25519-only connect shows no warning.
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import { HandledStore } from '@/services/walletconnect/handledStore';
import { proposalRefFor } from '@/services/walletconnect/requestRefs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react-native';
import { SecureKeyManager as Keys } from '@/services/secure/keyManager';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountMetadata, AccountType } from '@/types/wallet';
import {
  VOI_CHAIN_DATA,
  ALGORAND_MAINNET_CHAIN_DATA,
} from '@/services/walletconnect/__tests__/chainFixtures';
import {
  POST_QUANTUM_DAPP_WARNING_BODY,
  POST_QUANTUM_DAPP_WARNING_TITLE,
} from '@/services/secure/falcon/postQuantum';

const mockApprove = jest.fn();
let mockAcknowledged = false;
let mockReadAcknowledged: () => Promise<boolean> = async () => mockAcknowledged;
const mockAcknowledge = jest.fn(async () => {
  mockAcknowledged = true;
});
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
  WalletConnectService: {
    getInstance: () => ({ approveSession: mockApprove }),
  },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: { getInstance: () => ({}) },
}));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
  },
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/walletconnect/AccountSelectionItem', () => {
  const { Text } = require('react-native');
  return function AccountItem({ account }: { account: AccountMetadata }) {
    return <Text>{account.label}</Text>;
  };
});
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: { isLocked: false, isAuthenticated: true },
  }),
}));
// AuthContext writes the unlock state here on every transition. The app is
// unlocked when the screen renders; a test can lock it mid-flow, as the
// inactivity lock does.
let mockUnlocked = true;
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: {
    isUnlocked: () => mockUnlocked,
    setUnlocked: () => {},
    subscribe: () => () => {},
  },
}));
jest.mock('@/services/auth/reviewGrant', () => ({
  reviewGrant: {
    subscribe: () => () => {},
    isValid: () => false,
    leave: jest.fn(),
    revoke: jest.fn(),
    touch: jest.fn(),
  },
  walletConnectProposalKey: (a: string, b: string | number) =>
    JSON.stringify([a, `proposal-${b}`]),
}));
jest.mock('@/services/walletconnect/postQuantumDappWarning', () => ({
  isPostQuantumDappWarningAcknowledged: () => mockReadAcknowledged(),
  acknowledgePostQuantumDappWarning: () => mockAcknowledge(),
}));

import { ConnectReview } from '../SessionProposalScreen';
import { routeReviewBinding } from '@/services/walletconnect/reviewBinding';

const navigationStub = () => ({
  addListener: jest.fn(() => () => {}),
  navigate: jest.fn(),
  goBack: jest.fn(),
  popTo: jest.fn(),
  canGoBack: () => true,
  getState: () => ({ routes: [{ key: 'proposal-route' }] }),
  dispatch: jest.fn(),
});

function Screen() {
  const navigation = React.useMemo(() => navigationStub(), []);
  const binding = React.useMemo(
    () =>
      routeReviewBinding(
        navigation as unknown as Parameters<typeof routeReviewBinding>[0],
        'proposal-route'
      ),
    [navigation]
  );
  return <ConnectReview params={{ proposal }} binding={binding} />;
}

const falcon = {
  id: 'pq',
  address: 'PQ',
  label: 'Quantum',
  type: AccountType.FALCON,
} as AccountMetadata;
const standard = {
  id: 'std',
  address: 'STD',
  label: 'Standard',
  type: AccountType.STANDARD,
} as AccountMetadata;
const proposal = {
  id: 696,
  pairingTopic: 'pq-pairing',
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

let coordinator: RequestCoordinator;

beforeEach(async () => {
  await AsyncStorage.clear();
  mockAcknowledged = false;
  mockUnlocked = true;
  mockReadAcknowledged = async () => mockAcknowledged;
  mockAcknowledge.mockClear();
  const store = new HandledStore();
  coordinator = new RequestCoordinator({
    store,
    transport: {
      rejectRequestV2: async () => {},
      rejectRequestV1: async () => {},
      rejectProposalV2: async () => {},
      rejectProposalV1: async () => {},
    },
  });
  jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
  jest.spyOn(HandledStore, 'getInstance').mockReturnValue(store);
  await coordinator.admit(proposalRefFor(proposal));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(() => ({ remove: jest.fn() }));
  mockApprove.mockReset().mockResolvedValue(undefined);
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([falcon, standard]);
  // The post-quantum account signs with Falcon on Voi only.
  jest
    .mocked(Keys.getSigningInfo)
    .mockReset()
    .mockImplementation(async (address, network) => ({
      canSign: true,
      signingAddress: address,
      isRekeyed: false,
      scheme:
        address === 'PQ' && network === 'voi-mainnet'
          ? ('falcon' as const)
          : ('ed25519' as const),
    }));
});

afterEach(async () => {
  await cleanup();
  await act(async () => {});
  coordinator.__resetForTests();
  jest.restoreAllMocks();
});

const connect = async (view: Awaited<ReturnType<typeof render>>) => {
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  await act(async () => {
    await fireEvent.press(view.getByRole('button', { name: 'Connect' }));
  });
};

it('the post-quantum note renders under the account, naming its networks', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<Screen />);
  await waitFor(() =>
    expect(
      view.getByText(
        "Signs with a post-quantum key on Voi Network. Many dApps don't support these yet."
      )
    ).toBeTruthy()
  );
  expect(view.getAllByText(/post-quantum key/)).toHaveLength(1);
});

it('with a post-quantum account selected and no flag, Connect warns; Cancel sends and records nothing', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const decide = jest.spyOn(coordinator, 'decide');
  const view = await render(<Screen />);
  await connect(view);
  expect(alert).toHaveBeenCalledWith(
    POST_QUANTUM_DAPP_WARNING_TITLE,
    POST_QUANTUM_DAPP_WARNING_BODY,
    expect.any(Array)
  );
  const cancel = alert.mock.calls[0][2]!.find((b) => b.text === 'Cancel')!;
  expect(cancel.style).toBe('cancel');
  await act(async () => cancel.onPress?.());
  expect(decide).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
  expect(mockAcknowledge).not.toHaveBeenCalled();
  expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled();
});

it('Continue records the flag and connects with the post-quantum account', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<Screen />);
  await connect(view);
  const proceed = alert.mock.calls[0][2]!.find((b) => b.text === 'Continue')!;
  await act(async () => {
    proceed.onPress?.();
  });
  await waitFor(() => expect(mockApprove).toHaveBeenCalledTimes(1));
  expect(mockAcknowledge).toHaveBeenCalledTimes(1);
  expect(mockApprove).toHaveBeenCalledWith(proposal, [falcon, standard], {
    [falcon.id]: [VOI_CHAIN_DATA.chainId, ALGORAND_MAINNET_CHAIN_DATA.chainId],
    [standard.id]: [
      VOI_CHAIN_DATA.chainId,
      ALGORAND_MAINNET_CHAIN_DATA.chainId,
    ],
  });
});

it('an ed25519-only connect shows no warning', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([standard]);
  const view = await render(<Screen />);
  await connect(view);
  await waitFor(() => expect(mockApprove).toHaveBeenCalledTimes(1));
  expect(alert).not.toHaveBeenCalledWith(
    POST_QUANTUM_DAPP_WARNING_TITLE,
    expect.anything(),
    expect.anything()
  );
  expect(mockApprove).toHaveBeenCalledWith(proposal, [standard], {
    [standard.id]: [
      VOI_CHAIN_DATA.chainId,
      ALGORAND_MAINNET_CHAIN_DATA.chainId,
    ],
  });
});

it('two taps on Connect with the flag in storage only approve once', async () => {
  const actual = jest.requireActual(
    '@/services/walletconnect/postQuantumDappWarning'
  );
  await AsyncStorage.setItem(actual.POST_QUANTUM_DAPP_WARNING_KEY, '1');
  mockReadAcknowledged = actual.isPostQuantumDappWarningAcknowledged;
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const decide = jest.spyOn(coordinator, 'decide');
  const view = await render(<Screen />);
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  await act(async () => {
    fireEvent.press(view.getByRole('button', { name: 'Connect' }));
    fireEvent.press(view.getByRole('button', { name: 'Connect' }));
  });
  await waitFor(() => expect(mockApprove).toHaveBeenCalledTimes(1));
  expect(decide).toHaveBeenCalledTimes(1);
  expect(alert).not.toHaveBeenCalledWith(
    POST_QUANTUM_DAPP_WARNING_TITLE,
    expect.anything(),
    expect.anything()
  );
  expect(alert).not.toHaveBeenCalledWith('Request ended', expect.anything());
  expect(mockApprove).toHaveBeenCalledWith(proposal, [falcon, standard], {
    [falcon.id]: [VOI_CHAIN_DATA.chainId, ALGORAND_MAINNET_CHAIN_DATA.chainId],
    [standard.id]: [
      VOI_CHAIN_DATA.chainId,
      ALGORAND_MAINNET_CHAIN_DATA.chainId,
    ],
  });
});

it('backgrounding while the acknowledgement read is pending closes the proposal, and Connect does not approve', async () => {
  let resolveRead!: (value: boolean) => void;
  mockReadAcknowledged = () =>
    new Promise<boolean>((resolve) => {
      resolveRead = resolve;
    });
  const listeners: ((state: string) => void)[] = [];
  jest.mocked(AppState.addEventListener).mockImplementation((_, handler) => {
    listeners.push(handler as (state: string) => void);
    return { remove: jest.fn() };
  });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const decide = jest.spyOn(coordinator, 'decide');
  const settle = jest.spyOn(coordinator, 'settle');
  const view = await render(<Screen />);
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  await act(async () => {
    fireEvent.press(view.getByRole('button', { name: 'Connect' }));
  });
  expect(resolveRead).toBeDefined();
  await act(async () => {
    listeners.forEach((listener) => listener('background'));
  });
  expect(settle).toHaveBeenCalledWith(proposalRefFor(proposal), 'background');
  await act(async () => {
    resolveRead(true);
  });
  expect(decide).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

it('backgrounding while the acknowledgement read is pending, then reading false, shows no warning', async () => {
  let resolveRead!: (value: boolean) => void;
  mockReadAcknowledged = () =>
    new Promise<boolean>((resolve) => {
      resolveRead = resolve;
    });
  const listeners: ((state: string) => void)[] = [];
  jest.mocked(AppState.addEventListener).mockImplementation((_, handler) => {
    listeners.push(handler as (state: string) => void);
    return { remove: jest.fn() };
  });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const decide = jest.spyOn(coordinator, 'decide');
  const view = await render(<Screen />);
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  await act(async () => {
    fireEvent.press(view.getByRole('button', { name: 'Connect' }));
  });
  await act(async () => {
    listeners.forEach((listener) => listener('background'));
  });
  await act(async () => {
    resolveRead(false);
  });
  // No warning: the only alert is the route's result for the background close.
  expect(alert.mock.calls).toEqual([
    ['Request closed', 'Try again in the dApp.'],
  ]);
  expect(decide).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});

it('the app locking while the acknowledgement read is pending stops Connect', async () => {
  let resolveRead!: (value: boolean) => void;
  mockReadAcknowledged = () =>
    new Promise<boolean>((resolve) => {
      resolveRead = resolve;
    });
  const decide = jest.spyOn(coordinator, 'decide');
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<Screen />);
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  await act(async () => {
    fireEvent.press(view.getByRole('button', { name: 'Connect' }));
  });
  // The inactivity lock fires during the read; the review grant is not valid.
  mockUnlocked = false;
  await act(async () => {
    resolveRead(true);
  });
  expect(alert).not.toHaveBeenCalled();
  expect(decide).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});
