import { chainIdFor, NETWORK_CONFIGURATIONS } from '@/services/network/config';
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
let mockAvailable = (_id: string) => true;
jest.mock('@/services/network/config', () => ({
  ...jest.requireActual('@/services/network/config'),
  isNetworkAvailable: (id: string) => mockAvailable(id),
}));

// A WalletConnect request for a network that isn't active shows, on its own
// review screen and after any unlock, one row naming both networks with
// "Switch and review" and Reject; none of the review content or Sign until the
// switch is done. A hidden network shows the enable text and Reject only.
// Harness as in UniversalTransactionSigningScreen.test.tsx.

import React from 'react';
import { act, render, waitFor, fireEvent } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';

import { makeAccount } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;

// ---------------------------------------------------------------------------
// Mutable per-test state (all `mock`-prefixed so jest.mock factories may close
// over them; the factories read them lazily at call time).
// ---------------------------------------------------------------------------
type AssetParamsStub = { decimals: number; name?: string; unitName?: string };

let mockLocked = false;
let mockModalProps: any;
let mockRealController: any;
let mockBiometricEnabled = false;
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      isLocked: mockLocked,
      isAuthenticated: !mockLocked,
      biometricEnabled: mockBiometricEnabled,
      hasPin: true,
    },
  }),
}));
jest.mock('@/services/secure/sessionTeardown', () => ({
  clearSessionSecurity: jest.fn(() =>
    require('@/services/secure/SessionKeyVault').SessionKeyVault.clear()
  ),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getCredentialSource: jest.fn(async () => 'pin'),
    verifyPin: jest.fn(async () => true),
    hasPin: jest.fn(async () => true),
    getBiometricSecret: jest.fn(),
    isBiometricEnabled: jest.fn(async () => false),
    clearPrivateKeyCache: jest.fn(),
  },
}));

let mockAssetParams: Record<string, Record<string, AssetParamsStub | null>>;
let mockAccounts: {
  id: string;
  address: string;
  type: string;
  label: string;
}[];
let mockRoutes: Record<string, unknown>;
const mockGetCachedAssetParams = jest.fn();
const mockGetAssetInfo = jest.fn();
const mockResolveSigningRoute = jest.fn();
/** Registry callbacks by id (TASK-257: onDismiss on unmount). */
let mockRegistry: Record<
  string,
  {
    onDismiss?: () => void;
    onReject?: () => Promise<void>;
    onSwitchNetwork?: () => Promise<void>;
  }
> = {};

// `@/utils/bigint` re-exports through `@/utils/formatting`, which pulls in the
// zustand wallet store (and therefore AsyncStorage). Only the locale lookup is
// involved, so a minimal store stub keeps this a pure display test.
jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  supportedAuthenticationTypesAsync: jest.fn(async () => []),
  authenticateAsync: jest.fn(),
  AuthenticationType: { FACIAL_RECOGNITION: 2 },
}));

jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: undefined }) },
}));

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getCachedAssetParams: (assetId: number) =>
        mockGetCachedAssetParams(networkId, assetId),
      getAssetInfo: (assetId: number) => mockGetAssetInfo(networkId, assetId),
    }),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => mockAccounts,
  },
}));

const mockPreventCapture = jest.fn();
const mockEnableAppSwitcherProtection = jest.fn(
  async (_intensity?: number) => {}
);
jest.mock('expo-screen-capture', () => ({
  usePreventScreenCapture: (key?: string) => mockPreventCapture(key),
  enableAppSwitcherProtectionAsync: (intensity?: number) =>
    mockEnableAppSwitcherProtection(intensity),
  disableAppSwitcherProtectionAsync: async () => {},
}));

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: jest.fn(async () => ({ signingAddress: 'ADDR' })),
    getLedgerSigningInfo: jest.fn(async () => null),
    resolveSigningRoute: (address: string, networkId?: string) =>
      mockResolveSigningRoute(address, networkId),
  },
}));

jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () =>
    mockRealController ?? {
      getState: () => ({ state: 'idle' }),
      cleanup: jest.fn(),
      cancel: jest.fn(),
      clearUserCancellation: jest.fn(),
      hasEnteredSigner: jest.fn(() => false),
    },
}));

jest.mock('@/services/navigation/callbackRegistry', () => ({
  getNavigationCallbacks: (id?: string) => (id ? mockRegistry[id] : undefined),
  clearNavigationCallbacks: jest.fn(),
}));

jest.mock('@/components/UnifiedTransactionAuthModal', () => ({
  __esModule: true,
  default: (props: any) => {
    mockModalProps = props;
    return null;
  },
}));

jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
}));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

import { useNetworkStore } from '@/store/networkStore';
import UniversalTransactionSigningScreen from '../UniversalTransactionSigningScreen';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function paramsFor(networkId: NetworkId): algosdk.SuggestedParams {
  const config = NETWORK_CONFIGURATIONS[networkId];
  return {
    fee: 1000,
    firstValid: 1,
    lastValid: 1001,
    genesisID: config.genesisId,
    genesisHash: new Uint8Array(Buffer.from(config.genesisHash, 'base64')),
    flatFee: true,
    minFee: 1000,
  };
}

function pay(
  networkId: NetworkId,
  sender: string,
  amount: number,
  note?: string
): algosdk.Transaction {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount,
    suggestedParams: paramsFor(networkId),
    note: note ? Buffer.from(note) : undefined,
  });
}

const b64 = (txn: algosdk.Transaction): string =>
  Buffer.from(algosdk.encodeUnsignedTransaction(txn)).toString('base64');

const chainIdOf = (networkId: NetworkId): string =>
  chainIdFor(NETWORK_CONFIGURATIONS[networkId]);

let mockBeforeRemove: (() => void)[] = [];
const navigationStub = {
  canGoBack: () => false,
  goBack: jest.fn(),
  navigate: jest.fn(),
  replace: jest.fn(),
  addListener: (event: string, listener: () => void) => {
    if (event === 'beforeRemove') mockBeforeRemove.push(listener);
    return () => {
      mockBeforeRemove = mockBeforeRemove.filter((l) => l !== listener);
    };
  },
} as never;

function walletAccount(label: string, address: string) {
  return {
    id: `acct-${label}`,
    address,
    type: 'standard',
    label,
    color: '#000000',
  };
}

/**
 * Render the screen for a WalletConnect request bound to `networkId`, with the
 * given ARC-0001 entries and session-approved accounts.
 */
function renderScreen(options: {
  networkId: NetworkId;
  entries: { txn: string; signers?: string[]; authAddr?: string }[];
  approved: string[];
  reviewedAccount: { address: string; label: string };
  chainIdOverride?: string;
  walletConnect?: boolean;
  callbackId?: string;
  routeKey?: string;
  navigation?: unknown;
  networkGate?: unknown;
}) {
  const {
    networkId,
    entries,
    approved,
    reviewedAccount,
    chainIdOverride,
    walletConnect = true,
    callbackId,
    routeKey,
    navigation = navigationStub,
    networkGate,
  } = options;
  const chainId = chainIdOverride ?? chainIdOf(networkId);

  const params: Record<string, unknown> = {
    transactions: entries.map((e) => e.txn),
    account: walletAccount(reviewedAccount.label, reviewedAccount.address),
    networkId,
    chainId,
    title: 'WalletConnect Request',
    callbackId,
    networkGate,
  };
  if (walletConnect) {
    params.walletConnect = {
      transactions: entries,
      requestKey: 'topic-under-test:437',
      dapp: { name: 'Example dApp', url: 'https://example.org' },
      binding: {
        topic: 'topic-under-test',
        chainId,
        networkId,
        approvedAccounts: approved.map((a) => `${chainId}:${a}`),
      },
    };
  }

  return render(
    <UniversalTransactionSigningScreen
      navigation={navigation as never}
      route={{ key: routeKey, params } as never}
    />
  );
}

beforeEach(() => {
  useNetworkStore.setState({ currentNetwork: VOI });
  mockAvailable = () => true;
  mockLocked = false;
  mockRealController = undefined;
  mockBiometricEnabled = false;
  mockRegistry = {};
  mockBeforeRemove = [];
  mockAssetParams = {};
  mockAccounts = [];
  mockRoutes = {};
  mockGetCachedAssetParams.mockImplementation(
    async (networkId: string, assetId: number) =>
      mockAssetParams[networkId]?.[String(assetId)] ?? null
  );
  mockResolveSigningRoute.mockImplementation(async (address: string) => {
    return (
      mockRoutes[address] ?? {
        kind: 'unavailable',
        reason: 'Account not found',
      }
    );
  });
});

afterEach(() => {
  jest.clearAllMocks();
});

const owner = makeAccount('network-gate-owner').addr;
const gateText = 'This request is for Algorand; you are on Voi Network.';
async function open(networkGate: unknown, locked = false) {
  mockLocked = locked;
  mockAccounts = [walletAccount('Main', owner)];
  mockRoutes[owner] = { kind: 'software', signingAddress: owner };
  const onReject = jest.fn(async () => {});
  const onSwitchNetwork = jest.fn(async () => {});
  mockRegistry['gate-cb'] = { onReject, onSwitchNetwork };
  const screen = await renderScreen({
    networkId: ALGO,
    entries: [{ txn: b64(pay(ALGO, owner, 1)) }],
    approved: [owner],
    reviewedAccount: { address: owner, label: 'Main' },
    callbackId: 'gate-cb',
    networkGate,
  });
  return { screen, onReject, onSwitchNetwork };
}

it('an inactive network shows the row and no review content or Sign', async () => {
  const { screen, onSwitchNetwork, onReject } = await open({
    networkId: ALGO,
    activeNetworkId: VOI,
    canSwitch: true,
  });
  expect(screen.getByText(gateText)).toBeTruthy();
  expect(screen.getByText('Switch and review')).toBeTruthy();
  expect(screen.queryByText(/^Sign/)).toBeNull();
  expect(screen.queryByText('Signing Accounts')).toBeNull();
  expect(mockModalProps.visible).toBe(false);
  await fireEvent.press(screen.getByText('Switch and review'));
  expect(onSwitchNetwork).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByText('Reject'));
  expect(onReject).toHaveBeenCalledTimes(1);
});

it('a failed switch shows its error under the row', async () => {
  const { screen } = await open({
    networkId: ALGO,
    activeNetworkId: VOI,
    canSwitch: true,
    error: "Couldn't switch to Algorand. Try again, or reject the request.",
  });
  expect(screen.getByText(gateText)).toBeTruthy();
  expect(
    screen.getByText(
      "Couldn't switch to Algorand. Try again, or reject the request."
    )
  ).toBeTruthy();
  expect(screen.getByText('Switch and review')).toBeTruthy();
});

it('a hidden network shows the enable text and Reject only', async () => {
  mockAvailable = (id) => id !== ALGO;
  const { screen, onReject } = await open({
    networkId: ALGO,
    activeNetworkId: VOI,
    canSwitch: false,
  });
  expect(
    screen.getByText('Enable test networks to use Algorand.')
  ).toBeTruthy();
  expect(screen.queryByText('Switch and review')).toBeNull();
  expect(screen.queryByText(/^Sign/)).toBeNull();
  await fireEvent.press(screen.getByText('Reject'));
  expect(onReject).toHaveBeenCalledTimes(1);
});

it('the unlock comes first, then the row', async () => {
  const { screen } = await open(
    { networkId: ALGO, activeNetworkId: VOI, canSwitch: true },
    true
  );
  expect(screen.queryByText(gateText)).toBeNull();
  expect(screen.queryByText('Switch and review')).toBeNull();
});

it('with the request network active the review renders as before', async () => {
  useNetworkStore.setState({ currentNetwork: ALGO });
  const { screen } = await open(undefined);
  await waitFor(() =>
    expect(screen.getByText('Signing Accounts')).toBeTruthy()
  );
  expect(screen.queryByText(gateText)).toBeNull();
  expect(screen.queryByText('Switch and review')).toBeNull();
});

it('a switch away while the review is shown brings the row back', async () => {
  useNetworkStore.setState({ currentNetwork: ALGO });
  const { screen, onSwitchNetwork, onReject } = await open(undefined);
  await waitFor(() =>
    expect(screen.getByText('Signing Accounts')).toBeTruthy()
  );
  await act(async () => {
    useNetworkStore.setState({ currentNetwork: VOI });
  });
  expect(screen.getByText(gateText)).toBeTruthy();
  expect(screen.queryByText('Signing Accounts')).toBeNull();
  expect(screen.queryByText(/^Sign/)).toBeNull();
  await fireEvent.press(screen.getByText('Switch and review'));
  expect(onSwitchNetwork).toHaveBeenCalledTimes(1);
  await act(async () => {
    useNetworkStore.setState({ currentNetwork: ALGO });
  });
  await waitFor(() =>
    expect(screen.getByText('Signing Accounts')).toBeTruthy()
  );
  expect(screen.queryByText(gateText)).toBeNull();
  await fireEvent.press(screen.getByText('Reject'));
  expect(onReject).toHaveBeenCalledTimes(1);
});

it('a gate the route carried goes once its network is active', async () => {
  useNetworkStore.setState({ currentNetwork: ALGO });
  const { screen } = await open({
    networkId: ALGO,
    activeNetworkId: VOI,
    canSwitch: true,
  });
  await waitFor(() =>
    expect(screen.getByText('Signing Accounts')).toBeTruthy()
  );
  expect(screen.queryByText(gateText)).toBeNull();
});
