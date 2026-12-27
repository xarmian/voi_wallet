import React from 'react';
import { Alert, AppState, type AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Toast from 'react-native-toast-message';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import { HandledStore } from '@/services/walletconnect/handledStore';
import {
  proposalRefFor,
  v1ProposalRefFor,
} from '@/services/walletconnect/requestRefs';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SecureKeyManager as Keys } from '@/services/secure/keyManager';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { VOI_CHAIN_DATA } from '@/services/walletconnect/__tests__/chainFixtures';
import {
  WalletConnectRestartRequiredError,
  WalletConnectUnsupportedChainError,
} from '@/services/walletconnect';

const mockApprove = jest.fn();
const mockV1Approve = jest.fn();
const mockDirectReject = jest.fn();
jest.mock('@gorhom/bottom-sheet', () => ({}));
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
      getPairing: () => null,
      subscribePairing: () => () => {},
    }),
  },
}));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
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
  return function AccountItem({ account }: { account: AccountMetadata }) {
    return <Text>{account.address}</Text>;
  };
});
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children }: React.PropsWithChildren) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
let mockLocked = false;
let mockAuthChecked = true;
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      authChecked: mockAuthChecked,
      securityUnavailable: false,
      hasPin: true,
      pinSetupResume: false,
      isLocked: mockLocked,
      isAuthenticated: !mockLocked,
      biometricEnabled: false,
    },
  }),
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

import { ConnectReview } from '@/screens/walletconnect/SessionProposalScreen';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import { getHeadSession } from '../headSession';
import WalletConnectHost from '../WalletConnectHost';
import {
  reviewGrant,
  walletConnectProposalKey,
} from '@/services/auth/reviewGrant';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AppLockSignal } from '@/services/secure/appLockState';
const proposal = {
  id: 518,
  pairingTopic: 'fixture-pairing',
  requiredNamespaces: {
    algorand: { chains: [VOI_CHAIN_DATA.chainId], methods: [], events: [] },
  },
  proposer: {
    metadata: {
      name: 'fixture dApp',
      url: 'https://fixture.example',
      icons: [],
    },
  },
};
const account = {
  id: 'fixture-account',
  address: 'PRIVATE_ACCOUNT_ADDRESS',
  label: 'fixture account',
  type: AccountType.STANDARD,
} as AccountMetadata;
const ref = proposalRefFor(proposal);
let queue: RequestQueue;
let coordinator: RequestCoordinator;
let session: ReturnType<typeof getHeadSession>;
let changeState: (state: AppStateStatus) => void;
let params: { proposal: typeof proposal | undefined };
beforeEach(async () => {
  mockLocked = false;
  mockAuthChecked = true;
  reviewGrant.revoke(false);
  AppLockSignal.setUnlocked(true);
  SessionKeyVault.set('fixture', 'pin');
  jest.spyOn(reviewGrant, 'leave');
  await AsyncStorage.clear();
  const store = new HandledStore();
  coordinator = new RequestCoordinator({
    store,
    transport: {
      rejectRequestV1: async () => {},
      rejectRequestV2: async () => {},
      rejectProposalV1: async () => {},
      rejectProposalV2: async () => {},
    },
  });
  jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
  await coordinator.admit(ref);
  queue = new RequestQueue({
    coordinator,
    describeClose: (reason) => ({ title: reason }),
  });
  queue.push({ ref, payload: proposal, firstSeenMs: Date.now() });
  jest.spyOn(RequestQueue, 'getInstance').mockReturnValue(queue);
  session = getHeadSession(queue.getSnapshot().head!, { queue, coordinator });
  params = { proposal };
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockResolvedValue([account]);
  jest.mocked(Keys.getSigningInfo).mockResolvedValue({
    canSign: true,
    signingAddress: account.address,
    isRekeyed: false,
    scheme: 'ed25519' as const,
  });
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_event, listener) => {
      changeState = listener;
      return { remove: jest.fn() };
    });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockApprove.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  queue.__resetForTests();
  coordinator.__resetForTests();
  reviewGrant.revoke(false);
  SessionKeyVault.clear();
  AppLockSignal.setUnlocked(false);
  jest.restoreAllMocks();
});
const body = () => <ConnectReview params={params} binding={session.binding} />;
async function mount() {
  const view = await render(body());
  if (!mockLocked && params.proposal)
    await waitFor(() =>
      expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
    );
  return view;
}
const approve = async (view: Awaited<ReturnType<typeof render>>) =>
  fireEvent.press(view.getByRole('button', { name: 'Connect' }));
// The card is the only result surface: nothing is shown beside it.
const expectOnlyTheCard = (card: {
  title: string;
  message?: string;
  tone?: string;
}) => {
  expect(queue.getSnapshot().head).toBeNull();
  expect(queue.getSnapshot().result).toMatchObject({ ref, ...card });
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(Toast.show).not.toHaveBeenCalled();
};

it('DEFECT approve finishes the head and ignores Main (behaviour question for product at cutover)', async () => {
  const view = await mount();
  const decide = jest.spyOn(coordinator, 'decide');
  const settle = jest.spyOn(coordinator, 'settle');
  await approve(view);
  expect(decide).toHaveBeenCalledWith(ref, 'approved');
  expect(session.lastReason).toBeUndefined();
  expect(mockApprove).toHaveBeenCalledWith(proposal, [account], {
    [account.id]: [VOI_CHAIN_DATA.chainId],
  });
  expect(settle).not.toHaveBeenCalled();
  expectOnlyTheCard({
    title: 'Approved',
    message: 'Go back to the site to continue.',
  });
});
it('DEFECT reject settles declined and finishes once', async () => {
  const view = await mount();
  const settle = jest.spyOn(coordinator, 'settle');
  await fireEvent.press(view.getByText('Reject'));
  expect(settle).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(ref, 'declined');
  expect(queue.getSnapshot().result?.title).toBe('declined');
  expect(session.lastReason).toBe('declined');
});
it('DEFECT header back settles abandoned and finishes once', async () => {
  const view = await mount();
  const settle = jest.spyOn(coordinator, 'settle');
  await fireEvent.press(view.getByText('Header back'));
  expect(settle).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(ref, 'abandoned');
  expect(queue.getSnapshot().result?.title).toBe('abandoned');
  expect(session.lastReason).toBe('abandoned');
});
it('DEFECT beforeRemove equivalent: onLeave at real finish abandons once', async () => {
  await mount();
  const settle = jest.spyOn(coordinator, 'settle');
  await act(async () => {
    session.binding.nav.goBack();
  });
  expect(settle).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(ref, 'abandoned');
  expect(queue.getSnapshot().result?.title).toBe('abandoned');
  expect(session.lastReason).toBeUndefined();
});
it('DEFECT background closes; inactive keeps the head', async () => {
  await mount();
  const settle = jest.spyOn(coordinator, 'settle');
  await act(async () => changeState('inactive'));
  expect(queue.getSnapshot().head).not.toBeNull();
  await act(async () => changeState('background'));
  expect(settle).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(ref, 'background');
  expectOnlyTheCard({
    title: 'Request closed',
    message: 'Try again in the dApp.',
    tone: 'ended',
  });
});
it.each(['expired', 'session-ended'] as const)(
  'DEFECT %s external close has the route coordinator-call count',
  async (reason) => {
    await mount();
    const settle = jest.spyOn(coordinator, 'settle');
    await act(async () => {
      await coordinator.settle(ref, reason);
    });
    expectOnlyTheCard({
      title: 'Request ended',
      message:
        reason === 'expired'
          ? 'Request expired. Try again in the dApp.'
          : 'Connection ended. Reconnect in the dApp.',
      tone: 'ended',
    });
    expect(settle).toHaveBeenCalledTimes(1);
  }
);
it.each(['handled', 'unavailable'] as const)(
  'DEFECT %s admission closes without reading accounts',
  async (state) => {
    jest.spyOn(coordinator, 'ensureOpen').mockResolvedValueOnce(state);
    jest.mocked(MultiAccountWalletService.getAllAccounts).mockClear();
    await render(body());
    await waitFor(() => expect(queue.getSnapshot().head).toBeNull());
    expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
    if (state === 'handled')
      expectOnlyTheCard({
        title: 'Request ended',
        message:
          'Request already handled. Check the dApp before you try again.',
        tone: 'ended',
      });
    // Unavailable says nothing of its own: the close's card, no message.
    else {
      expectOnlyTheCard({ title: 'abandoned' });
      expect(queue.getSnapshot().result?.message).toBeUndefined();
    }
  }
);
it('REGRESSION missing proposal never settles on any exit', async () => {
  params = { proposal: undefined };
  const settle = jest.spyOn(coordinator, 'settle');
  const view = await mount();
  await fireEvent.press(view.getByText('Header back'));
  expect(settle).not.toHaveBeenCalled();
  expect(queue.getSnapshot().result).not.toBeNull();
});
it('REGRESSION equivalent params replay keeps the same binding and head', async () => {
  const view = await mount();
  const settle = jest.spyOn(coordinator, 'settle');
  params = { proposal: { ...proposal } };
  await view.rerender(body());
  expect(settle).not.toHaveBeenCalled();
  expect(queue.getSnapshot().head?.ref).toEqual(ref);
});
it('REGRESSION coordinator closure owns subsequent removal', async () => {
  const view = await mount();
  await act(async () => {
    await coordinator.settle(ref, 'load-failed');
  });
  const settle = jest.spyOn(coordinator, 'settle');
  session.end();
  await view.unmount();
  expect(settle).not.toHaveBeenCalled();
  expect(queue.getSnapshot().result?.title).toBe('load-failed');
});
it('DEFECT load failure settles load-failed and finishes', async () => {
  jest
    .mocked(MultiAccountWalletService.getAllAccounts)
    .mockRejectedValueOnce(new Error('offline'));
  const settle = jest.spyOn(coordinator, 'settle');
  await render(body());
  await waitFor(() => expect(queue.getSnapshot().head).toBeNull());
  expect(settle).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(ref, 'load-failed');
  expectOnlyTheCard({
    title: "Couldn't load accounts",
    message: 'Nothing was shared with the dApp. Try again in the dApp.',
    tone: 'ended',
  });
  expect(JSON.stringify(queue.getSnapshot())).not.toContain('offline');
});
it('DEFECT second tap during approval decides once', async () => {
  const view = await mount();
  let finish!: (won: boolean) => void;
  const decide = jest.spyOn(coordinator, 'decide').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  let button = view.getByRole('button', { name: 'Connect' });
  while (!button.props.onClick) button = button.parent!;
  await act(async () => {
    button.props.onClick();
    button.props.onClick();
  });
  expect(decide).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish(true);
  });
  expect(mockApprove).toHaveBeenCalledTimes(1);
  expect(queue.getSnapshot().result).not.toBeNull();
});
it('DEFECT locked gate rejection needs no account reads', async () => {
  mockLocked = true;
  jest.mocked(MultiAccountWalletService.getAllAccounts).mockClear();
  const view = await mount();
  const settle = jest.spyOn(coordinator, 'settle');
  await fireEvent.press(view.getByText('Reject'));
  expect(settle).toHaveBeenCalledWith(ref, 'declined');
  expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
  expect(queue.getSnapshot().result?.title).toBe('declined');
  expect(session.lastReason).toBe('declined');
});
it('DEFECT already settled rejection keeps the first result', async () => {
  const view = await mount();
  await act(async () => {
    await coordinator.settle(ref, 'declined');
  });
  const result = queue.getSnapshot().result;
  await fireEvent.press(view.getByText('Reject'));
  expect(queue.getSnapshot().result).toBe(result);
});
it('DEFECT decision write failure keeps approval retryable', async () => {
  const view = await mount();
  jest
    .mocked(AsyncStorage.setItem)
    .mockRejectedValueOnce(new Error('fixture storage failure'));
  await approve(view);
  expect(queue.getSnapshot().head).not.toBeNull();
  expect(mockApprove).not.toHaveBeenCalled();
  await approve(view);
  expect(mockApprove).toHaveBeenCalledTimes(1);
  expect(queue.getSnapshot().head).toBeNull();
});

it('DEFECT proposal real body active lock without grant hides seeded account from text and labels', async () => {
  const view = await render(<WalletConnectHost />);
  await waitFor(() => expect(view.getByText(account.address)).toBeTruthy());
  mockLocked = true;
  await view.rerender(<WalletConnectHost />);
  expect(JSON.stringify(view.toJSON())).not.toContain(account.address);
});
it('DEFECT proposal real lock (AppLockSignal) revokes a valid grant and hides the seeded account from text', async () => {
  const requestKey = walletConnectProposalKey(
    proposal.pairingTopic,
    proposal.id
  );
  reviewGrant.mintForWaiting([requestKey]);
  const view = await render(<WalletConnectHost />);
  await waitFor(() => expect(view.getByText(account.address)).toBeTruthy());
  AppLockSignal.setUnlocked(false);
  mockLocked = true;
  await view.rerender(<WalletConnectHost />);
  expect(reviewGrant.isValid(requestKey)).toBe(false);
  expect(JSON.stringify(view.toJSON())).not.toContain(account.address);
});

// Dropped by the dev lead as unreachable: a grant that survives the lock. A real
// lock revokes it (the real-lock test above), and the cover and the lock signal
// come from the same AuthContext state; lockCoverCondition.test.ts pins both.

it('DEFECT proposal before signer survives active lock/unlock then reaches the real coordinator decide path', async () => {
  const view = await render(<WalletConnectHost />);
  await waitFor(() => expect(view.getByText(account.address)).toBeTruthy());
  const settle = jest.spyOn(coordinator, 'settle');
  const decide = jest.spyOn(coordinator, 'decide');
  const leave = jest.fn();
  session.binding.onLeave(leave);
  const binding = session.binding;
  mockLocked = true;
  await view.rerender(<WalletConnectHost />);
  mockLocked = false;
  await view.rerender(<WalletConnectHost />);
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  expect(getHeadSession(session.item, { queue, coordinator })).toBe(session);
  expect(session.binding).toBe(binding);
  expect(settle).not.toHaveBeenCalled();
  expect(reviewGrant.leave).not.toHaveBeenCalled();
  expect(leave).not.toHaveBeenCalled();
  await approve(view);
  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide).toHaveBeenCalledWith(ref, 'approved');
  expect(session.lastReason).toBeUndefined();
  expect(mockApprove).toHaveBeenCalledTimes(1);
});

const COULD_NOT_CONNECT = "Couldn't connect";
it.each([
  [
    new Error('No signable accounts available'),
    'unsupported-accounts',
    {
      title: COULD_NOT_CONNECT,
      message:
        'None of the selected accounts can connect on the networks this dApp asked for. Nothing was shared with it.',
    },
  ],
  [
    new Error('relay unavailable'),
    'load-failed',
    {
      title: COULD_NOT_CONNECT,
      message: 'The connection could not be completed. Try again in the dApp.',
    },
  ],
  [
    new WalletConnectRestartRequiredError(),
    'load-failed',
    {
      title: COULD_NOT_CONNECT,
      message: 'Restart the app to connect to dApps again.',
    },
  ],
  // The service already answered the dApp for an unsupported chain.
  [
    new WalletConnectUnsupportedChainError(),
    null,
    {
      title: 'Network not supported',
      message:
        "This dApp asked to connect on a network Voi Wallet doesn't support. Nothing was shared with it.",
    },
  ],
] as const)(
  'DEFECT approval failure %s preserves the route answer and shows only fixed copy on the card',
  async (error, reason, card) => {
    const view = await mount();
    const sendError = jest.spyOn(coordinator, 'sendError');
    mockApprove.mockRejectedValueOnce(error);
    await approve(view);
    if (reason) expect(sendError).toHaveBeenCalledWith(ref, reason);
    else expect(sendError).not.toHaveBeenCalled();
    // A connection that failed after the decision never reads as a success.
    expectOnlyTheCard({ ...card, tone: 'ended' });
    // A library's raw text is shown nowhere; only our own errors' fixed copy is.
    if (Object.getPrototypeOf(error) === Error.prototype)
      expect(JSON.stringify(queue.getSnapshot())).not.toContain(error.message);
  }
);
it('DEFECT approval that lost the decision shows only the card that says the request ended', async () => {
  const view = await mount();
  jest.spyOn(coordinator, 'decide').mockResolvedValueOnce(false);
  await approve(view);
  expect(mockApprove).not.toHaveBeenCalled();
  expectOnlyTheCard({
    title: 'Request ended',
    message: 'Request expired. Try again in the dApp.',
    tone: 'ended',
  });
});
it('DEFECT a proposal naming only unsupported networks settles unsupported-chain and finishes silently', async () => {
  params = {
    proposal: {
      ...proposal,
      requiredNamespaces: {},
      optionalNamespaces: {
        algorand: {
          chains: ['algorand:mFgazF-2uRS1tMiL9dsj01hJGySEmPN2'],
          methods: [],
          events: [],
        },
      },
    } as unknown as typeof proposal,
  };
  const settle = jest.spyOn(coordinator, 'settle');
  const view = await render(body());
  await waitFor(() => expect(queue.getSnapshot().head).toBeNull());
  expect(settle).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(ref, 'unsupported-chain');
  expect(queue.getSnapshot().result?.title).toBe('unsupported-chain');
  expect(session.lastReason).toBe('unsupported-chain');
  expect(view.queryByRole('button', { name: 'Connect' })).toBeNull();
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(mockApprove).not.toHaveBeenCalled();
});
it('DEFECT the host stops drawing a drawn proposal: it settles abandoned once and ends the head', async () => {
  const view = await render(<WalletConnectHost />);
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  const settle = jest.spyOn(coordinator, 'settle');
  mockAuthChecked = false;
  await view.rerender(<WalletConnectHost />);
  expect(view.toJSON()).toBeNull();
  expect(settle).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(ref, 'abandoned');
  expect(queue.getSnapshot().head).toBeNull();
  expect(queue.getSnapshot().result?.title).toBe('abandoned');
});
it('DEFECT approval in flight ignores background', async () => {
  const view = await mount();
  let finish!: (won: boolean) => void;
  const decide = jest.spyOn(coordinator, 'decide').mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      })
  );
  const settle = jest.spyOn(coordinator, 'settle');
  let button = view.getByRole('button', { name: 'Connect' });
  while (!button.props.onClick) button = button.parent!;
  await act(async () => {
    button.props.onClick();
  });
  await act(async () => changeState('background'));
  expect(settle).not.toHaveBeenCalled();
  expect(queue.getSnapshot().head).not.toBeNull();
  expect(decide).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish(true);
  });
  expect(mockApprove).toHaveBeenCalledTimes(1);
});
it('DEFECT expired admission finishes before loading accounts', async () => {
  jest.spyOn(coordinator, 'ensureOpen').mockResolvedValueOnce('expired');
  jest.mocked(MultiAccountWalletService.getAllAccounts).mockClear();
  await render(body());
  await waitFor(() => expect(queue.getSnapshot().head).toBeNull());
  expect(MultiAccountWalletService.getAllAccounts).not.toHaveBeenCalled();
  expectOnlyTheCard({
    title: 'Request ended',
    message: 'Request expired. Try again in the dApp.',
    tone: 'ended',
  });
});
it('DEFECT expired coordinator head disappears before another approval can publish', async () => {
  const view = await render(<WalletConnectHost />);
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
  );
  await act(async () => {
    await coordinator.settle(ref, 'expired');
  });
  expect(view.queryByRole('button', { name: 'Connect' })).toBeNull();
  expect(mockApprove).not.toHaveBeenCalled();
  expectOnlyTheCard({
    title: 'Request ended',
    message: 'Request expired. Try again in the dApp.',
  });
});

it.each(['approve', 'reject', 'approval failure'] as const)(
  'DEFECT v1 host proposal %s preserves coordinator ownership and finishes',
  async (exit) => {
    queue.__resetForTests();
    const sessionRequest = {
      topic: 'fixture-pairing',
      id: 519,
      peerId: 'fixture-peer',
      chainId: 416001,
      peerMeta: { name: 'fixture v1 dApp', icons: [] },
    };
    const v1Ref = v1ProposalRefFor(sessionRequest);
    await coordinator.admit(v1Ref);
    queue.push({
      ref: v1Ref,
      payload: sessionRequest,
      firstSeenMs: Date.now(),
    });
    mockV1Approve.mockReset().mockResolvedValue(undefined);
    if (exit === 'approval failure')
      mockV1Approve.mockRejectedValueOnce(
        new Error('No signable accounts available')
      );
    const view = await render(<WalletConnectHost />);
    await waitFor(() =>
      expect(view.getByRole('button', { name: 'Connect' })).toBeEnabled()
    );
    const settle = jest.spyOn(coordinator, 'settle');
    const decide = jest.spyOn(coordinator, 'decide');
    if (exit === 'reject') {
      await fireEvent.press(view.getByText('Reject'));
      expect(settle).toHaveBeenCalledTimes(1);
      expect(settle).toHaveBeenCalledWith(v1Ref, 'declined');
      expect(decide).not.toHaveBeenCalled();
    } else {
      await approve(view);
      expect(decide).toHaveBeenCalledTimes(1);
      expect(decide).toHaveBeenCalledWith(v1Ref, 'approved');
      expect(mockV1Approve).toHaveBeenCalledTimes(1);
      expect(settle).not.toHaveBeenCalled();
    }
    expect(queue.getSnapshot().head).toBeNull();
    expect(queue.getSnapshot().result?.ref).toEqual(v1Ref);
  }
);

it('DEFECT back while the decide write is in flight is saved by settle awaiting the decision (row D)', async () => {
  const view = await mount();
  let finishWrite!: (recorded: boolean) => void;
  // Only the store write is held: the real coordinator.decide runs, so the
  // coordinator's own `deciding` wait is what is under test.
  jest.spyOn(HandledStore.prototype, 'markHandled').mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        finishWrite = resolve;
      })
  );
  const decide = jest.spyOn(coordinator, 'decide');
  const settle = jest.spyOn(coordinator, 'settle');
  const sendError = jest.spyOn(coordinator, 'sendError');
  let button = view.getByRole('button', { name: 'Connect' });
  while (!button.props.onClick) button = button.parent!;
  await act(async () => {
    button.props.onClick();
  });
  expect(decide).toHaveBeenCalledWith(ref, 'approved');
  expect(mockApprove).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.press(view.getByText('Header back'));
  });
  expect(settle).toHaveBeenCalledWith(ref, 'abandoned');
  // The back is parked behind the write: nothing is answered or closed yet.
  expect(sendError).not.toHaveBeenCalled();
  expect(coordinator.isOpen(ref)).toBe(true);
  expect(mockApprove).not.toHaveBeenCalled();

  await act(async () => {
    finishWrite(true);
  });
  // The approval won: the dApp is connected, never rejected.
  expect(await settle.mock.results[0].value).toBe('already-settled');
  expect(sendError).not.toHaveBeenCalled();
  expect(mockApprove).toHaveBeenCalledTimes(1);
  expect(queue.getSnapshot().result).toMatchObject({ title: 'Approved' });
});
