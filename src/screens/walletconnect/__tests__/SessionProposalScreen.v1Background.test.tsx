/**
 * The app goes to the background while a v1 connection is being approved. The
 * review, the coordinator with its store and the v1 connection are the real
 * ones, on a fake bridge. No key material: the keys are placeholders.
 */
import React from 'react';
import { Alert } from 'react-native';
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react-native';

jest.mock(
  '@/platform',
  () => require('@/services/walletconnect/v1/__tests__/fakeStorage').platform
);
jest.mock(
  '@react-native-async-storage/async-storage',
  () =>
    require('@/services/walletconnect/v1/__tests__/fakeStorage').asyncStorage
);
// Only the random source is replaced: the native one yields zeros under jest.
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: async (count: number) =>
    new Uint8Array(jest.requireActual('crypto').randomBytes(count)),
}));
let mockCanSign = true;
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: async () => ({ canSign: mockCanSign, scheme: 'ed25519' }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => [
      { id: 'std', address: 'STD', label: 'Standard', type: 'standard' },
    ],
  },
}));
jest.mock('@/services/walletconnect', () => ({
  ...jest.requireActual('@/services/walletconnect/config'),
  WalletConnectUnsupportedChainError: class extends Error {},
  WalletConnectRestartRequiredError: class extends Error {},
  WalletConnectService: { getInstance: () => ({}) },
}));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({ allowUnsupportedNetworks: false }),
  },
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/walletconnect/AccountSelectionItem', () => () => null);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      isLocked: false,
      isAuthenticated: true,
      biometricEnabled: false,
    },
  }),
}));
jest.mock('@/services/secure/appLockState', () => ({
  AppLockSignal: {
    isUnlocked: () => true,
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
  walletConnectProposalKey: (topic: string, id: string | number) =>
    JSON.stringify([topic, `proposal-${id}`]),
}));

import { createCoordinatorTransport } from '@/services/walletconnect/coordinatorTransport';
import { HandledStore } from '@/services/walletconnect/handledStore';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import { v1ProposalRefFor } from '@/services/walletconnect/requestRefs';
import type { ReviewBinding } from '@/services/walletconnect/reviewBinding';
import { WalletConnectV1Connections } from '@/services/walletconnect/v1';
import {
  FakeDapp,
  installFakeBridge,
} from '@/services/walletconnect/v1/__tests__/fakeBridge';
import {
  hold,
  resetStorage,
} from '@/services/walletconnect/v1/__tests__/fakeStorage';
import {
  appState,
  APPROVAL,
  controlAppState,
  keyOf,
  settle,
  Wallet,
} from '@/services/walletconnect/v1/__tests__/harness';
import { ConnectReview } from '../SessionProposalScreen';

const A = 'topic-a';
const REFUSAL = expect.objectContaining({ id: 1, error: expect.anything() });

describe('a v1 connection that is approved as the app is left', () => {
  let bridge: ReturnType<typeof installFakeBridge>['bridge'];
  let restore: () => void;
  let wallet: Wallet;
  let dapp: FakeDapp;
  let coordinator: RequestCoordinator;
  let view: Awaited<ReturnType<typeof render>>;
  const nav = { goBack: jest.fn(), popOrReplace: jest.fn() };
  const showResult = jest.fn();

  beforeEach(async () => {
    for (const level of ['log', 'warn', 'error'] as const)
      jest.spyOn(console, level).mockImplementation(() => {});
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockCanSign = true;
    resetStorage();
    controlAppState('active');
    ({ bridge, restore } = installFakeBridge());
    wallet = new Wallet(bridge);
    jest
      .spyOn(WalletConnectV1Connections, 'getInstance')
      .mockReturnValue(wallet.connections);
    coordinator = new RequestCoordinator({
      store: new HandledStore(),
      transport: createCoordinatorTransport(),
    });
    jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
    dapp = await wallet.pair(A, keyOf(1), 1);
    await coordinator.admit(v1ProposalRefFor({ topic: A, id: 1 }));
    view = await render(
      <ConnectReview
        params={{
          proposal: undefined,
          version: 1,
          sessionRequest: wallet.proposals[0],
        }}
        binding={
          {
            nav,
            onLeave: () => () => {},
            showResult,
          } as unknown as ReviewBinding
        }
      />
    );
    await waitFor(() => expect(connectButton()).toBeEnabled());
  });
  afterEach(async () => {
    await cleanup();
    coordinator.__resetForTests();
    await wallet.close();
    restore();
    jest.restoreAllMocks();
  });

  const connectButton = () => view.getByRole('button', { name: 'Connect' });
  /** Presses Connect, and leaves the app while that is recorded. */
  const leaveWhileRecording = async (options?: { fails: boolean }) => {
    const recording = hold('rowWrite', options);
    // It settles with the approval.
    const pressing = fireEvent.press(connectButton());
    await recording.reached;
    appState('background');
    await settle();
    return {
      finish: async () => {
        recording.release();
        // The wallet waits a moment after it has subscribed.
        await new Promise((done) => setTimeout(done, 150));
      },
      pressing,
    };
  };

  it('keeps its socket, sends the approval, and closes it then', async () => {
    const recording = await leaveWhileRecording();
    expect(wallet.openSockets()).toHaveLength(1);
    await recording.finish();
    expect(await dapp.received()).toEqual([APPROVAL]);
    expect(wallet.openSockets()).toEqual([]);
    await recording.pressing;
    expect(wallet.topics()).toEqual([A]);
    expect(nav.popOrReplace).toHaveBeenCalledTimes(1);
    expect(showResult).not.toHaveBeenCalled();
  });

  it('refuses before the socket closes when no account can sign any more', async () => {
    const recording = await leaveWhileRecording();
    mockCanSign = false;
    await recording.finish();
    expect(await dapp.received()).toEqual([REFUSAL]);
    expect(wallet.openSockets()).toEqual([]);
    await recording.pressing;
    expect(wallet.topics()).toEqual([]);
    expect(showResult).toHaveBeenCalledWith(
      "Couldn't connect",
      expect.any(String)
    );
  });

  it('lets go of the socket when the approval can not be recorded', async () => {
    const recording = await leaveWhileRecording({ fails: true });
    await recording.finish();
    await recording.pressing;
    expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      'Could not record your approval. Try again.'
    );
    expect(await dapp.received()).toEqual([]);
    expect(wallet.openSockets()).toEqual([]);
  });

  it('sends the approval also when the review is gone meanwhile', async () => {
    const recording = await leaveWhileRecording();
    const leaving = view.unmount();
    await recording.finish();
    await recording.pressing;
    await leaving;
    expect(await dapp.received()).toEqual([APPROVAL]);
    expect(wallet.openSockets()).toEqual([]);
  });
});
