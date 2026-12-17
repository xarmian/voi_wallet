jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * The review of an in-app group the wallet built with its own fees: a Falcon
 * signer shows as signable only when the route's flag comes with bytes the
 * builder registered; the fee plan is "unchanged", or blocked below the
 * Falcon floor. Without a registration, or for a dApp request, the flag
 * changes nothing.
 */
import { activateApproval } from './helpers/activateApproval';
import React from 'react';
import { Alert } from 'react-native';
import { render, waitFor, act } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';

import { makeAccount } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
import {
  POST_QUANTUM_UNSUPPORTED_COPY,
  WALLET_BUILT_FEE_TOO_LOW_COPY,
  WALLET_BUILT_GROUP_EXPIRED_COPY,
  WalletBuiltGroupExpiredError,
} from '@/services/secure/falcon/postQuantum';
import {
  clearWalletBuiltGroups,
  registerWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';

const VOI = NetworkId.VOI_MAINNET;

let mockModalProps: any;
let mockAccounts: {
  id: string;
  address: string;
  type: string;
  label: string;
  color: string;
}[];
let mockRoutes: Record<string, unknown>;
const mockResolveSigningRoute = jest.fn();
const mockGetSuggestedParams = jest.fn();

jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      isLocked: false,
      isAuthenticated: true,
      biometricEnabled: false,
      hasPin: true,
    },
  }),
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
      getCachedAssetParams: async () => null,
      getAssetInfo: async () => null,
      getSuggestedParams: () => mockGetSuggestedParams(networkId),
    }),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => mockAccounts,
  },
}));
jest.mock('expo-screen-capture', () => ({
  usePreventScreenCapture: () => {},
  enableAppSwitcherProtectionAsync: async () => {},
  disableAppSwitcherProtectionAsync: async () => {},
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: (address: string, networkId?: string) =>
      mockResolveSigningRoute(address, networkId),
  },
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({
    getState: () => ({ state: 'idle' }),
    cleanup: jest.fn(),
    cancel: jest.fn(),
    clearUserCancellation: jest.fn(),
    hasEnteredSigner: jest.fn(() => false),
    hasReceivedSignature: jest.fn(() => false),
  }),
}));
jest.mock('@/services/navigation/callbackRegistry', () => ({
  getNavigationCallbacks: () => undefined,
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
jest.mock('@/services/walletconnect/postQuantumDappWarning', () => ({
  isPostQuantumDappWarningAcknowledged: async () => true,
  acknowledgePostQuantumDappWarning: async () => {},
}));

import { deriveChatKey } from '@/services/messaging/chatKeys';
import { buildRegistrationGroup } from '@/services/messaging/registration';
import { useNetworkStore } from '@/store/networkStore';
import { AppLockSignal } from '@/services/secure/appLockState';
import UniversalTransactionSigningScreen from '../UniversalTransactionSigningScreen';
import { chainIdFor, NETWORK_CONFIGURATIONS } from '@/services/network/config';

const config = NETWORK_CONFIGURATIONS[VOI];
const GH = new Uint8Array(Buffer.from(config.genesisHash, 'base64'));

function pay(sender: string, fee: number, amount = 1) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount,
    suggestedParams: {
      flatFee: true,
      fee,
      minFee: 1000,
      firstValid: 1,
      lastValid: 1001,
      genesisID: config.genesisId,
      genesisHash: GH,
    },
  });
}
const b64 = (t: algosdk.Transaction) =>
  Buffer.from(algosdk.encodeUnsignedTransaction(t)).toString('base64');

const F = makeAccount('built-falcon').addr.toString();
const E = makeAccount('built-ed').addr.toString();

const account = (label: string, address: string, type = 'standard') => ({
  id: `acct-${label}`,
  address,
  type,
  label,
  color: '#000000',
});

const suggested = (minFee: bigint) => ({
  flatFee: false,
  fee: 0n,
  minFee,
  firstValid: 1n,
  lastValid: 1001n,
  genesisID: config.genesisId,
  genesisHash: GH,
});

async function renderScreen(
  transactions: string[],
  reviewed: string,
  extra: Record<string, unknown> = { walletBuiltFees: true }
) {
  const navigation = {
    canGoBack: () => false,
    goBack: jest.fn(),
    navigate: jest.fn(),
    addListener: () => () => {},
  };
  const params = {
    transactions,
    account: mockAccounts.find((a) => a.address === reviewed),
    networkId: VOI,
    title: 'Confirm stake',
    ...extra,
  };
  return render(
    <UniversalTransactionSigningScreen
      navigation={navigation as never}
      route={{ key: 'built-route', params } as never}
    />
  );
}

const pressSign = async (view: Awaited<ReturnType<typeof renderScreen>>) => {
  await act(async () => {
    await activateApproval(view.getByText('Sign with PIN'));
  });
};

beforeEach(() => {
  clearWalletBuiltGroups();
  AppLockSignal.setUnlocked(true);
  useNetworkStore.setState({ currentNetwork: VOI });
  mockModalProps = undefined;
  mockAccounts = [account('Quantum', F, 'falcon'), account('Alpha', E)];
  mockRoutes = {
    [F]: {
      kind: 'falcon',
      signingAccountId: 'acct-Quantum',
      signingAddress: F,
    },
    [E]: { kind: 'software', signingAddress: E },
  };
  mockResolveSigningRoute.mockImplementation(
    async (address: string) =>
      mockRoutes[address] ?? { kind: 'unavailable', reason: 'Not found' }
  );
  mockGetSuggestedParams.mockReset();
  mockGetSuggestedParams.mockResolvedValue(suggested(1000n));
});

afterEach(() => jest.restoreAllMocks());

describe('wallet-built fees on the review', () => {
  it('registered: the Falcon signer is signable, the fee unchanged, and the flag reaches the signer', async () => {
    const txns = algosdk
      .assignGroupID([pay(F, 3000), pay(F, 8000, 2)])
      .map((t) => b64(t));
    registerWalletBuiltGroup(txns, VOI);
    const view = await renderScreen(txns, F);
    await waitFor(() =>
      expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0)
    );
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );
    expect(view.queryByTestId('pq-fee-adjusted-banner')).toBeNull();
    expect(view.queryByTestId('pq-fee-blocked-banner')).toBeNull();
    expect(view.queryByText(WALLET_BUILT_FEE_TOO_LOW_COPY)).toBeNull();

    await pressSign(view);
    expect(mockModalProps.visible).toBe(true);
    // A group the wallet built names no website.
    expect(mockModalProps.message).toBe('Sign 2 transactions');
    const params = mockModalProps.request.walletConnectParams;
    expect(params.walletBuiltFees).toBe(true);
    expect(params.transactions.map((e: { txn: string }) => e.txn)).toEqual(
      txns
    );
    expect(params.reviewedPostQuantumSigners).toEqual([F]);
    expect(params.sessionBinding).toBeNull();
    expect(params).not.toHaveProperty('dappTransactions');
  });

  it('a chat key group: both payments are listed and signed at the fees it was built with', async () => {
    const built = await buildRegistrationGroup({
      account: F,
      auth: F,
      next: deriveChatKey(new Uint8Array(32).fill(1), 'falcon1024', F),
      scheme: 'falcon1024',
    });
    expect(built.fees).toBe(6000n);
    const view = await renderScreen(built.transactions, F);
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );
    expect(view.getAllByText(/Post-quantum key/)).toHaveLength(2);
    expect(view.getByText(/voi-msg-key:v1:/)).toBeTruthy();
    expect(view.getByText(/voi-msg-key:v3:/)).toBeTruthy();
    expect(view.queryByText(/Dangerous operation/)).toBeNull();
    expect(
      view.getByText('This changes the key others use to send you messages.')
    ).toBeTruthy();
    expect(view.queryByTestId('pq-fee-adjusted-banner')).toBeNull();
    expect(view.queryByTestId('pq-fee-blocked-banner')).toBeNull();

    await pressSign(view);
    expect(mockModalProps.visible).toBe(true);
    const params = mockModalProps.request.walletConnectParams;
    expect(params.walletBuiltFees).toBe(true);
    expect(params.transactions.map((e: { txn: string }) => e.txn)).toEqual(
      built.transactions
    );
  });

  it('the total fee is shown for a registered group of several payments only', async () => {
    const several = algosdk
      .assignGroupID([pay(E, 1234), pay(E, 1000, 2), pay(E, 1000, 3)])
      .map((t) => b64(t));
    const one = [b64(pay(E, 1000))];
    registerWalletBuiltGroup(several, VOI);
    registerWalletBuiltGroup(one, VOI);
    const view = await renderScreen(several, E);
    expect(view.getByText('Total fee:')).toBeTruthy();
    expect(view.getByText('0.003234 VOI')).toBeTruthy();
    await view.unmount();
    const single = await renderScreen(one, E);
    expect(single.queryByText('Total fee:')).toBeNull();
    await single.unmount();
    const chain = chainIdFor(config);
    const dapp = await renderScreen(several, E, {
      walletBuiltFees: true,
      chainId: chain,
      walletConnect: {
        transactions: several.map((txn) => ({ txn })),
        requestKey: 'topic-built:2',
        dapp: { name: 'Example dApp', url: 'https://example.org' },
        binding: {
          topic: 'topic-built',
          chainId: chain,
          networkId: VOI,
          approvedAccounts: [`${chain}:${E}`],
        },
      },
    });
    expect(dapp.queryByText('Total fee:')).toBeNull();
  });

  it('a retry after the registration is used up says the review expired', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const txns = algosdk
      .assignGroupID([pay(F, 3000), pay(F, 8000, 2)])
      .map((t) => b64(t));
    registerWalletBuiltGroup(txns, VOI);
    const view = await renderScreen(txns, F);
    await waitFor(() =>
      expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0)
    );
    await pressSign(view);
    await act(async () => {
      await mockModalProps.onComplete(false, {
        error: new WalletBuiltGroupExpiredError(),
      });
    });
    expect(alert).toHaveBeenLastCalledWith(
      expect.any(String),
      WALLET_BUILT_GROUP_EXPIRED_COPY
    );
    expect(alert.mock.calls.at(-1)?.[1]).not.toMatch(/post-quantum/i);
  });

  it('unregistered: the flag changes nothing and the Falcon signer is declined', async () => {
    const txns = [b64(pay(F, 3000))];
    const view = await renderScreen(txns, F);
    // As today for an in-app batch: the post-quantum signer is declined.
    await waitFor(() =>
      expect(view.getByText(/Declined — .*post-quantum/)).toBeTruthy()
    );
    expect(view.queryByText(/Post-quantum key/)).toBeNull();
    expect(mockResolveSigningRoute).toHaveBeenCalled();
    expect(POST_QUANTUM_UNSUPPORTED_COPY).toMatch(/post-quantum/);
    expect(mockGetSuggestedParams).not.toHaveBeenCalled();
    await pressSign(view);
    expect(mockModalProps?.visible ?? false).toBe(false);
  });

  it('below the Falcon floor: blocked with its message, and Approve opens nothing', async () => {
    const txns = algosdk
      .assignGroupID([pay(F, 2999), pay(F, 3000, 2)])
      .map((t) => b64(t));
    registerWalletBuiltGroup(txns, VOI);
    const view = await renderScreen(txns, F);
    await waitFor(() =>
      expect(view.getByText(WALLET_BUILT_FEE_TOO_LOW_COPY)).toBeTruthy()
    );
    expect(WALLET_BUILT_FEE_TOO_LOW_COPY).toBe(
      "This transaction's fee is too low for a post-quantum signature. Go back and try again."
    );
    await pressSign(view);
    expect(mockModalProps.visible).toBe(false);
    expect(mockModalProps.request).toBeNull();
  });

  it('a dApp request carrying the flag is not treated as wallet-built', async () => {
    const txns = [b64(pay(E, 1000))];
    registerWalletBuiltGroup(txns, VOI);
    const chain = chainIdFor(config);
    const view = await renderScreen(txns, E, {
      walletBuiltFees: true,
      chainId: chain,
      walletConnect: {
        transactions: txns.map((txn) => ({ txn })),
        requestKey: 'topic-built:1',
        dapp: { name: 'Example dApp', url: 'https://example.org' },
        binding: {
          topic: 'topic-built',
          chainId: chain,
          networkId: VOI,
          approvedAccounts: [`${chain}:${E}`],
        },
      },
    });
    await waitFor(() =>
      expect(view.getAllByText(/Software key/).length).toBeGreaterThan(0)
    );
    await pressSign(view);
    const params = mockModalProps.request.walletConnectParams;
    expect(params).not.toHaveProperty('walletBuiltFees');
  });

  it('an ed25519 in-app group with no flag is handed over as before', async () => {
    const txns = [b64(pay(E, 1000))];
    const view = await renderScreen(txns, E, {});
    await waitFor(() =>
      expect(view.getAllByText(/Software key/).length).toBeGreaterThan(0)
    );
    await pressSign(view);
    const params = mockModalProps.request.walletConnectParams;
    expect(params).not.toHaveProperty('walletBuiltFees');
    expect(mockGetSuggestedParams).not.toHaveBeenCalled();
  });
});
