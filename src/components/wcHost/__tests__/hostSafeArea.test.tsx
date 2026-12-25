import React from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { render } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import { reviewGrant } from '@/services/auth/reviewGrant';
import { registerNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { chainIdFor, NETWORK_CONFIGURATIONS } from '@/services/network/config';
import { AppLockSignal } from '@/services/secure/appLockState';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { HandledStore } from '@/services/walletconnect/handledStore';
import { RequestCoordinator } from '@/services/walletconnect/requestCoordinator';
import { RequestQueue } from '@/services/walletconnect/requestQueue';
import {
  proposalRefFor,
  requestRefFor,
} from '@/services/walletconnect/requestRefs';
import { NetworkId } from '@/types/network';
import { AccountType } from '@/types/wallet';
import { getHeadSession } from '../headSession';
import WalletConnectHost from '../WalletConnectHost';

jest.mock('react-native-safe-area-context', () => {
  const React = require('react') as typeof import('react');
  const { View } = require('react-native');
  const insets = { top: 24, bottom: 16, left: 0, right: 0 };
  const frame = { x: 0, y: 0, width: 390, height: 844 };
  const SafeAreaInsetsContext = React.createContext<typeof insets | null>(null);
  const SafeAreaFrameContext = React.createContext<typeof frame | null>(null);

  function useRequiredValue<T>(context: React.Context<T | null>) {
    const value = React.useContext(context);
    if (value === null) {
      throw new Error(
        'No safe area value available. Make sure you are rendering `<SafeAreaProvider>` at the top of your app.'
      );
    }
    return value;
  }

  function useSafeAreaInsets() {
    return useRequiredValue(SafeAreaInsetsContext);
  }

  function SafeAreaView({ children }: React.PropsWithChildren) {
    // Read insets like SafeAreaView on web so the signing review also checks
    // for a provider even though its header has no scroll-driven frost.
    useSafeAreaInsets();
    return <View>{children}</View>;
  }

  return {
    SafeAreaInsetsContext,
    SafeAreaFrameContext,
    SafeAreaProvider: ({ children }: React.PropsWithChildren) => (
      <SafeAreaFrameContext.Provider value={frame}>
        <SafeAreaInsetsContext.Provider value={insets}>
          {children}
        </SafeAreaInsetsContext.Provider>
      </SafeAreaFrameContext.Provider>
    ),
    useSafeAreaInsets,
    useSafeAreaFrame: () => useRequiredValue(SafeAreaFrameContext),
    SafeAreaView,
    initialWindowMetrics: null,
  };
});

jest.mock('@gorhom/bottom-sheet', () => ({}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      authChecked: true,
      securityUnavailable: false,
      hasPin: true,
      pinSetupResume: false,
      isLocked: false,
      isAuthenticated: true,
      biometricEnabled: false,
    },
  }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
  useActiveAccount: () => undefined,
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: async () => [mockAccount] },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getCachedAssetParams: async () => null,
      getAssetInfo: async () => undefined,
    }),
  },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: async () => ({
      canSign: true,
      signingAddress: mockAccount.address,
      isRekeyed: false,
      scheme: 'ed25519',
    }),
    getLedgerSigningInfo: async () => null,
    resolveSigningRoute: async () => ({
      kind: 'software',
      signingAddress: mockAccount.address,
    }),
  },
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getCredentialSource: async () => 'pin',
    hasPin: async () => true,
    isBiometricEnabled: async () => false,
    clearPrivateKeyCache: jest.fn(),
  },
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({
    getState: () => ({ state: 'idle' }),
    subscribe: () => () => {},
    hasEnteredSigner: () => false,
    cleanup: jest.fn(),
    resetAfterDismiss: jest.fn(),
  }),
}));
jest.mock('@/services/walletconnect', () => ({
  ...jest.requireActual('@/services/walletconnect/config'),
  WalletConnectService: { getInstance: () => ({}) },
}));
jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({
      getPairing: () => null,
      subscribePairing: () => () => {},
    }),
  },
}));
jest.mock('@/services/remoteSigner', () => ({ RemoteSignerService: {} }));
jest.mock('@/components/remoteSigner', () => ({
  AnimatedQRScanner: () => null,
  AnimatedQRCode: () => null,
}));
jest.mock('expo-screen-capture', () => ({
  usePreventScreenCapture: jest.fn(),
  enableAppSwitcherProtectionAsync: async () => {},
  disableAppSwitcherProtectionAsync: async () => {},
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

const networkId = NetworkId.VOI_MAINNET;
const config = NETWORK_CONFIGURATIONS[networkId];
const chainId = chainIdFor(config);
const { addr: owner, pk: publicKey } = makeAccount('host-request-details');
const mockAccount = {
  id: 'host-owner',
  address: owner,
  publicKey,
  label: 'fixture account',
  type: AccountType.STANDARD,
};
let queue: RequestQueue;
let coordinator: RequestCoordinator;
let appState: typeof AppState.currentState;

beforeEach(async () => {
  reviewGrant.revoke(false);
  AppLockSignal.setUnlocked(true);
  SessionKeyVault.set('fixture', 'pin');
  appState = AppState.currentState;
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    value: 'active',
  });
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(() => ({ remove: jest.fn() }));
  await AsyncStorage.clear();
  coordinator = new RequestCoordinator({
    store: new HandledStore(),
    transport: {
      rejectRequestV1: async () => {},
      rejectRequestV2: async () => {},
      rejectProposalV1: async () => {},
      rejectProposalV2: async () => {},
    },
  });
  jest.spyOn(RequestCoordinator, 'getInstance').mockReturnValue(coordinator);
  queue = new RequestQueue({ coordinator });
  jest.spyOn(RequestQueue, 'getInstance').mockReturnValue(queue);
});

afterEach(() => {
  queue.__resetForTests();
  coordinator.__resetForTests();
  reviewGrant.revoke(false);
  SessionKeyVault.clear();
  AppLockSignal.setUnlocked(false);
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    value: appState,
  });
  jest.restoreAllMocks();
});

it('renders the connect review header for a queued WalletConnect v2 proposal', async () => {
  const proposal = {
    id: 518,
    pairingTopic: 'fixture-pairing',
    requiredNamespaces: {
      algorand: { chains: [chainId], methods: [], events: [] },
    },
    proposer: {
      metadata: {
        name: 'fixture dApp',
        url: 'https://fixture.example',
        icons: [],
      },
    },
  };
  const ref = proposalRefFor(proposal);
  await coordinator.admit(ref);
  queue.push({ ref, payload: proposal, firstSeenMs: Date.now() });

  const view = await render(<WalletConnectHost />);
  expect(
    view.getByRole('header', { name: 'Connect to dApp' })
  ).toBeOnTheScreen();
  expect(
    view.getByTestId('header-frost', { includeHiddenElements: true })
  ).toHaveStyle({ top: -24 });
});

it('renders the transaction review header for a queued signing request', async () => {
  const request = { topic: 'fixture-topic', id: 1 };
  const ref = requestRefFor(request);
  await coordinator.admit(ref);
  queue.push({ ref, payload: request, firstSeenMs: Date.now() });
  const session = getHeadSession(queue.getSnapshot().head!, {
    queue,
    coordinator,
  });
  jest.spyOn(session.controller!, 'start').mockResolvedValue(undefined);
  const callbackId = registerNavigationCallbacks({
    onReject: () => session.controller!.reject(),
    onEnd: async (reason) => {
      await coordinator.settle(ref, reason);
    },
  });
  const txn = algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: owner,
    receiver: owner,
    amount: 987654321n,
    assetIndex: 424242n,
    suggestedParams: {
      fee: 1000,
      flatFee: true,
      minFee: 1000,
      firstValid: 1,
      lastValid: 1001,
      genesisID: config.genesisId,
      genesisHash: new Uint8Array(Buffer.from(config.genesisHash, 'base64')),
    },
  });
  const encoded = Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString(
    'base64'
  );
  session.presentReview({
    transactions: [encoded],
    account: mockAccount,
    chainId,
    networkId,
    title: 'fixture request',
    callbackId,
    walletConnect: {
      ref,
      transactions: [{ txn: encoded }],
      requestKey: 'fixture-key',
      binding: {
        topic: request.topic,
        chainId,
        networkId,
        approvedAccounts: [chainId + ':' + owner],
      },
      dapp: { name: 'fixture dApp' },
    },
  });

  const view = await render(<WalletConnectHost />);
  expect(
    view.getByRole('header', { name: 'fixture request' })
  ).toBeOnTheScreen();
});
