import { activateApproval } from './helpers/activateApproval';
import { chainIdFor, NETWORK_CONFIGURATIONS } from '@/services/network/config';
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * The review of a dApp request signed with a post-quantum (Falcon) key: the
 * fee plan's display (adjusted, blocked, checking, failed), the bytes handed
 * to the signer, the review binding after the fee settles, the one-time
 * warning at Approve, and the fee alert for a sign-time refusal. An ed25519
 * request is unchanged and fetches no fee quote.
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, waitFor, fireEvent, act } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';

import { makeAccount } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
import {
  FalconFeeTooLowError,
  POST_QUANTUM_DAPP_FEE_TOO_LOW_COPY,
  POST_QUANTUM_DAPP_WARNING_BODY,
  POST_QUANTUM_DAPP_WARNING_TITLE,
  POST_QUANTUM_FEE_ADJUSTED_COPY,
  POST_QUANTUM_FEE_ADJUSTED_TITLE,
  POST_QUANTUM_FEE_ALERT_TITLE,
  POST_QUANTUM_FEE_QUOTE_FAILED_COPY,
  postQuantumFeeBlockedCopy,
} from '@/services/secure/falcon/postQuantum';
import { planPostQuantumFees } from '@/services/transactions/pqGroupFees';

const VOI = NetworkId.VOI_MAINNET;

let mockModalProps: any;
/** Every distinct request the auth modal was shown open with. */
let mockOpenedRequests: unknown[] = [];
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
let mockAcknowledged = true;
let mockReadAcknowledged: () => Promise<boolean> = async () => mockAcknowledged;
const mockAcknowledge = jest.fn(async () => {
  mockAcknowledged = true;
});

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
    if (
      props.visible &&
      props.request &&
      !mockOpenedRequests.includes(props.request)
    ) {
      mockOpenedRequests.push(props.request);
    }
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
  isPostQuantumDappWarningAcknowledged: () => mockReadAcknowledged(),
  acknowledgePostQuantumDappWarning: () => mockAcknowledge(),
}));

import { useNetworkStore } from '@/store/networkStore';
import {
  reviewGrant,
  walletConnectReviewDigest,
} from '@/services/auth/reviewGrant';
import { AppLockSignal } from '@/services/secure/appLockState';
import UniversalTransactionSigningScreen from '../UniversalTransactionSigningScreen';

const config = NETWORK_CONFIGURATIONS[VOI];
const CHAIN = chainIdFor(config);
const GH = new Uint8Array(Buffer.from(config.genesisHash, 'base64'));

function pay(sender: string, fee: number, rekeyTo?: string) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount: 1,
    ...(rekeyTo ? { rekeyTo } : {}),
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

const fAccount = makeAccount('pq-review-falcon');
const F = fAccount.addr.toString();
const E = makeAccount('pq-review-ed').addr.toString();
const X = makeAccount('pq-review-other').addr.toString();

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

type Verify = {
  validation: 'VALID' | 'INVALID' | 'UNKNOWN';
  origin: string;
  isScam: boolean;
};

function screenParams(
  entries: { txn: string }[],
  reviewed: string,
  verify?: Verify
) {
  return {
    transactions: entries.map((e) => e.txn),
    account: mockAccounts.find((a) => a.address === reviewed),
    networkId: VOI,
    chainId: CHAIN,
    title: 'WalletConnect Request',
    walletConnect: {
      transactions: entries,
      requestKey: 'topic-pq:696',
      dapp: { name: 'Example dApp', url: 'https://example.org' },
      binding: {
        topic: 'topic-pq',
        chainId: CHAIN,
        networkId: VOI,
        approvedAccounts: [F, E, X].map((a) => `${CHAIN}:${a}`),
      },
      ...(verify ? { verify } : {}),
    },
  };
}

async function renderScreen(
  entries: { txn: string }[],
  reviewed: string,
  verify?: Verify
) {
  const navigation = {
    canGoBack: () => false,
    goBack: jest.fn(),
    navigate: jest.fn(),
    addListener: () => () => {},
  };
  const element = (params: ReturnType<typeof screenParams>) => (
    <UniversalTransactionSigningScreen
      navigation={navigation as never}
      route={{ key: 'pq-route', params } as never}
    />
  );
  const view = await render(element(screenParams(entries, reviewed, verify)));
  return Object.assign(view, {
    /** The same review, now showing `next` (same request key). */
    showEntries: (next: { txn: string }[], nextReviewed: string) =>
      view.rerender(element(screenParams(next, nextReviewed))),
  });
}

const pressSign = async (view: Awaited<ReturnType<typeof renderScreen>>) => {
  await act(async () => {
    await activateApproval(view.getByText('Sign with PIN'));
  });
};

beforeEach(() => {
  // The mocked auth state is unlocked; AuthContext mirrors it here.
  AppLockSignal.setUnlocked(true);
  useNetworkStore.setState({ currentNetwork: VOI });
  mockModalProps = undefined;
  mockOpenedRequests = [];
  mockAcknowledged = true;
  mockReadAcknowledged = async () => mockAcknowledged;
  mockAcknowledge.mockClear();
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

afterEach(() => {
  jest.restoreAllMocks();
});

describe('post-quantum fees on the review', () => {
  it('adjusted: badge, requested fee and banner; Approve hands over the plan bytes and the dApp entries; binds once after the quote', async () => {
    jest.spyOn(reviewGrant, 'isValid').mockReturnValue(true);
    jest.spyOn(reviewGrant, 'isUnspent').mockReturnValue(false);
    const bind = jest.spyOn(reviewGrant, 'bind').mockReturnValue(true);
    let release!: (value: unknown) => void;
    mockGetSuggestedParams.mockImplementation(
      () => new Promise((resolve) => (release = resolve))
    );
    const group = algosdk.assignGroupID([pay(F, 1000), pay(E, 1000)]);
    const entries = group.map((t) => ({ txn: b64(t) }));
    const view = await renderScreen(entries, E);

    await waitFor(() =>
      expect(view.getByText('Checking the post-quantum fee…')).toBeTruthy()
    );
    expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0);
    expect(view.getByText('Post-quantum')).toBeTruthy();
    expect(bind).not.toHaveBeenCalled();

    await act(async () => release(suggested(1000n)));
    await waitFor(() =>
      expect(view.getByTestId('pq-fee-adjusted-0')).toBeTruthy()
    );
    expect(view.queryByTestId('pq-fee-adjusted-1')).toBeNull();
    expect(view.getByText('Requested by the dApp: 0.001 VOI')).toBeTruthy();
    expect(view.getByText('0.003 VOI')).toBeTruthy();
    expect(view.getByTestId('pq-fee-adjusted-banner')).toBeTruthy();
    expect(view.getByText(POST_QUANTUM_FEE_ADJUSTED_TITLE)).toBeTruthy();
    expect(view.getByText(POST_QUANTUM_FEE_ADJUSTED_COPY)).toBeTruthy();

    const plan = planPostQuantumFees({
      transactions: entries,
      slots: [
        { signs: true, falcon: true },
        { signs: true, falcon: false },
      ],
      quote: { minFee: 1000n, perByte: 0n },
    });
    if (plan.kind !== 'adjusted') throw new Error(plan.kind);
    expect(bind).toHaveBeenCalledTimes(1);
    expect(bind).toHaveBeenCalledWith(
      'topic-pq:696',
      walletConnectReviewDigest({
        requestNetworkId: VOI,
        sessionBindingNetworkId: VOI,
        transactions: plan.transactions,
        reviewedSigners: [F, E],
      })
    );

    await pressSign(view);
    const params = mockModalProps.request.walletConnectParams;
    expect(params.transactions.map((e: { txn: string }) => e.txn)).toEqual(
      plan.transactions.map((e) => e.txn)
    );
    expect(params.dappTransactions).toBe(entries);
    expect(params.decodedTransactions).toBeUndefined();
    expect(params.reviewedPostQuantumSigners).toEqual([F]);
    expect(mockModalProps.visible).toBe(true);
  });

  it('ed25519: the route entries are handed over as they are, with no quote and nothing adjusted', async () => {
    mockAccounts = [account('Alpha', E)];
    const entries = [{ txn: b64(pay(E, 1000)) }];
    const view = await renderScreen(entries, E);
    await waitFor(() =>
      expect(view.getAllByText(/Software key/).length).toBeGreaterThan(0)
    );
    await pressSign(view);
    const params = mockModalProps.request.walletConnectParams;
    expect(params.transactions).toBe(entries);
    expect(params).not.toHaveProperty('dappTransactions');
    expect(params).not.toHaveProperty('reviewedPostQuantumSigners');
    expect(mockGetSuggestedParams).not.toHaveBeenCalled();
    expect(view.queryByText('Adjusted')).toBeNull();
    expect(view.queryByTestId('pq-fee-adjusted-banner')).toBeNull();
  });

  it('blocked: the banner shows and Approve opens no auth modal', async () => {
    const group = algosdk.assignGroupID([pay(F, 1000), pay(X, 1000)]);
    const view = await renderScreen(
      group.map((t) => ({ txn: b64(t) })),
      F
    );
    await waitFor(() =>
      expect(view.getByTestId('pq-fee-blocked-banner')).toBeTruthy()
    );
    expect(
      view.getByText(postQuantumFeeBlockedCopy('other-signer'))
    ).toBeTruthy();
    await pressSign(view);
    expect(mockModalProps.visible).toBe(false);
    expect(mockModalProps.request).toBeNull();
  });

  it('backstop: with no flag, Approve shows the warning; Cancel opens nothing; Continue sets the flag and opens the modal', async () => {
    mockAcknowledged = false;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await renderScreen([{ txn: b64(pay(F, 3000)) }], F);
    await waitFor(() =>
      expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0)
    );
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );

    await pressSign(view);
    expect(alert).toHaveBeenCalledWith(
      POST_QUANTUM_DAPP_WARNING_TITLE,
      POST_QUANTUM_DAPP_WARNING_BODY,
      expect.any(Array)
    );
    const cancel = alert.mock.calls[0][2]!.find((b) => b.text === 'Cancel')!;
    expect(cancel.style).toBe('cancel');
    await act(async () => cancel.onPress?.());
    expect(mockModalProps.visible).toBe(false);
    expect(mockAcknowledge).not.toHaveBeenCalled();

    await pressSign(view);
    const proceed = alert.mock.calls[1][2]!.find((b) => b.text === 'Continue')!;
    await act(async () => {
      proceed.onPress?.();
    });
    await waitFor(() => expect(mockModalProps.visible).toBe(true));
    expect(mockAcknowledge).toHaveBeenCalledTimes(1);
    const params = mockModalProps.request.walletConnectParams;
    // The dApp's 3000 carries the surcharge on top: 5000.
    expect(params.dappTransactions).toHaveLength(1);
    expect(
      algosdk.decodeUnsignedTransaction(
        Buffer.from(params.transactions[0].txn, 'base64')
      ).fee
    ).toBe(5000n);
    expect(params.reviewedPostQuantumSigners).toEqual([F]);
  });

  it("a pre-signed entry from the Falcon account isn't in the reviewed post-quantum signers", async () => {
    const blob = Buffer.from(pay(F, 1000).signTxn(fAccount.sk)).toString(
      'base64'
    );
    const entries = [{ txn: blob }, { txn: b64(pay(E, 1000)) }];
    const view = await renderScreen(entries, E);
    await waitFor(() =>
      expect(view.getAllByText(/Software key/).length).toBeGreaterThan(0)
    );
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );
    await pressSign(view);
    expect(mockModalProps.visible).toBe(true);
    const params = mockModalProps.request.walletConnectParams;
    expect(params.transactions).toBe(entries);
    expect(params).not.toHaveProperty('reviewedPostQuantumSigners');
    // Nothing is signed with Falcon, so no fee quote is read.
    expect(mockGetSuggestedParams).not.toHaveBeenCalled();
  });

  it('with no flag, a pre-signed entry from the Falcon account shows no warning on Approve', async () => {
    mockAcknowledged = false;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const blob = Buffer.from(pay(F, 1000).signTxn(fAccount.sk)).toString(
      'base64'
    );
    const entries = [{ txn: blob }, { txn: b64(pay(E, 1000)) }];
    const view = await renderScreen(entries, E);
    await waitFor(() =>
      expect(view.getAllByText(/Software key/).length).toBeGreaterThan(0)
    );
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );
    await pressSign(view);
    expect(alert).not.toHaveBeenCalledWith(
      POST_QUANTUM_DAPP_WARNING_TITLE,
      expect.anything(),
      expect.anything()
    );
    expect(mockModalProps.visible).toBe(true);
  });

  it('two taps on Approve while the acknowledgement is read from storage open the auth modal once', async () => {
    const reads: ((value: boolean) => void)[] = [];
    mockReadAcknowledged = () =>
      new Promise<boolean>((resolve) => reads.push(resolve));
    const view = await renderScreen([{ txn: b64(pay(F, 3000)) }], F);
    await waitFor(() =>
      expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0)
    );
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );

    await act(async () => {
      activateApproval(view.getByText('Sign with PIN'));
      activateApproval(view.getByText('Sign with PIN'));
    });
    for (const resolve of [...reads]) {
      await act(async () => resolve(true));
    }
    expect(mockModalProps.visible).toBe(true);
    expect(mockOpenedRequests).toHaveLength(1);
    expect(reads).toHaveLength(1);
  });

  it('the app locking while the acknowledgement is read shows no warning and opens nothing', async () => {
    const reads: ((value: boolean) => void)[] = [];
    mockReadAcknowledged = () =>
      new Promise<boolean>((resolve) => reads.push(resolve));
    const alert = jest.spyOn(Alert, 'alert');
    const view = await renderScreen([{ txn: b64(pay(F, 3000)) }], F);
    await waitFor(() =>
      expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0)
    );
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );
    await act(async () => {
      activateApproval(view.getByText('Sign with PIN'));
    });
    // The inactivity lock fires during the read; the review grant is not valid.
    AppLockSignal.setUnlocked(false);
    for (const resolve of [...reads]) {
      await act(async () => resolve(false));
    }
    expect(alert).not.toHaveBeenCalled();
    expect(mockOpenedRequests).toHaveLength(0);
  });

  it('the app locking while an acknowledged read is pending opens no auth modal', async () => {
    const reads: ((value: boolean) => void)[] = [];
    mockReadAcknowledged = () =>
      new Promise<boolean>((resolve) => reads.push(resolve));
    const view = await renderScreen([{ txn: b64(pay(F, 3000)) }], F);
    await waitFor(() =>
      expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0)
    );
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );
    await act(async () => {
      activateApproval(view.getByText('Sign with PIN'));
    });
    // The inactivity lock fires during the read; the review grant is not valid.
    AppLockSignal.setUnlocked(false);
    for (const resolve of [...reads]) {
      await act(async () => resolve(true));
    }
    expect(mockOpenedRequests).toHaveLength(0);
  });

  it("the warning's Continue opens nothing once the plan is blocked", async () => {
    mockAcknowledged = false;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await renderScreen([{ txn: b64(pay(F, 3000)) }], F);
    await waitFor(() =>
      expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
    );
    await waitFor(() =>
      expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0)
    );
    await pressSign(view);
    const proceed = alert.mock.calls[0][2]!.find((b) => b.text === 'Continue')!;

    const group = algosdk.assignGroupID([pay(F, 1000), pay(X, 1000)]);
    await view.showEntries(
      group.map((t) => ({ txn: b64(t) })),
      F
    );
    await waitFor(() =>
      expect(view.getByTestId('pq-fee-blocked-banner')).toBeTruthy()
    );

    await act(async () => {
      proceed.onPress?.();
    });
    expect(mockAcknowledge).toHaveBeenCalledTimes(1);
    expect(mockModalProps.visible).toBe(false);
    expect(mockOpenedRequests).toHaveLength(0);
  });

  it('quote failure: the failure copy with Retry; Approve inert until it reads', async () => {
    mockGetSuggestedParams.mockRejectedValue(new Error('offline'));
    const view = await renderScreen([{ txn: b64(pay(F, 1000)) }], F);
    await waitFor(() =>
      expect(view.getByText(POST_QUANTUM_FEE_QUOTE_FAILED_COPY)).toBeTruthy()
    );
    await pressSign(view);
    expect(mockModalProps.visible).toBe(false);

    mockGetSuggestedParams.mockResolvedValue(suggested(1000n));
    await act(async () => {
      await fireEvent.press(view.getByText('Retry'));
    });
    await waitFor(() =>
      expect(view.getByTestId('pq-fee-adjusted-0')).toBeTruthy()
    );
    expect(mockGetSuggestedParams).toHaveBeenCalledTimes(2);
    await pressSign(view);
    expect(mockModalProps.visible).toBe(true);
  });

  it('a FalconFeeTooLowError result shows the post-quantum fee alert', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await renderScreen([{ txn: b64(pay(F, 3000)) }], F);
    await waitFor(() => expect(mockModalProps).toBeTruthy());
    await act(async () => {
      await mockModalProps.onComplete(false, {
        error: new FalconFeeTooLowError(3000n, 6000n),
      });
    });
    expect(alert).toHaveBeenLastCalledWith(
      POST_QUANTUM_FEE_ALERT_TITLE,
      POST_QUANTUM_DAPP_FEE_TOO_LOW_COPY
    );
  });

  it('an airgap account rekeyed to a key held here signs beside a post-quantum entry', async () => {
    mockAccounts = [
      account('Airgap', E, 'remote_signer'),
      account('Quantum', F, 'falcon'),
    ];
    mockRoutes[E] = { kind: 'software', signingAddress: X, rekeyedTo: X };
    const view = await renderScreen(
      [{ txn: b64(pay(E, 1000)) }, { txn: b64(pay(F, 3000)) }],
      E
    );
    expect(
      await view.findByText(/Signs with Quantum .*Post-quantum key/)
    ).toBeTruthy();
    expect(
      view.queryByText(/the airgap signer can't make a post-quantum signature/)
    ).toBeNull();
  });

  it.each([
    [
      'an airgap account',
      'remote_signer',
      { kind: 'remote-signer', signingAddress: E },
    ],
    [
      'an account rekeyed to one',
      'standard',
      { kind: 'remote-signer', signingAddress: X, rekeyedTo: X },
    ],
  ])(
    '%s first: the post-quantum entry says the airgap signer cannot make its signature',
    async (_name, type, route) => {
      mockAccounts = [
        account('Airgap', E, type),
        account('Quantum', F, 'falcon'),
      ];
      mockRoutes[E] = route;
      const view = await renderScreen(
        [{ txn: b64(pay(E, 1000)) }, { txn: b64(pay(F, 3000)) }],
        E
      );
      expect(
        await view.findByText(
          /Declined — the airgap signer can't make a post-quantum signature/
        )
      ).toBeTruthy();
      expect(view.queryByText(/cannot combine/)).toBeNull();
      expect(view.getByText(/Airgap signer \(QR\)/)).toBeTruthy();
    }
  );

  it('a post-quantum entry first: the airgap entry says the two cannot be combined', async () => {
    mockRoutes[E] = { kind: 'remote-signer', signingAddress: X, rekeyedTo: X };
    const view = await renderScreen(
      [{ txn: b64(pay(F, 3000)) }, { txn: b64(pay(E, 1000)) }],
      F
    );
    expect(
      await view.findByText(
        /Declined — one request cannot combine the airgap signer and other signing methods/
      )
    ).toBeTruthy();
  });
});

const SCAM_LABEL = 'Sign a request from a site reported as a scam anyway';
const DANGER_LABEL = 'Acknowledge dangerous transaction warning';
const SCAM: Verify = {
  validation: 'UNKNOWN',
  origin: 'https://scam.example',
  isScam: true,
};

// The acknowledgement read awaits; a box unticked meanwhile must still stop
// the auth modal from opening.
describe.each([
  ['the scam tick', SCAM_LABEL, () => [{ txn: b64(pay(F, 3000)) }], SCAM],
  [
    'the rekey danger tick',
    DANGER_LABEL,
    () => [{ txn: b64(pay(F, 3000, X)) }],
    undefined,
  ],
] as const)(
  '%s while the acknowledged read is pending',
  (_name, label, entries, verify) => {
    const pressSignDuringRead = async (untick: boolean) => {
      const reads: ((value: boolean) => void)[] = [];
      mockReadAcknowledged = () =>
        new Promise<boolean>((resolve) => reads.push(resolve));
      const view = await renderScreen(entries(), F, verify);
      await waitFor(() =>
        expect(view.getAllByText(/Post-quantum key/).length).toBeGreaterThan(0)
      );
      await waitFor(() =>
        expect(view.queryByText('Checking the post-quantum fee…')).toBeNull()
      );
      expect(view.queryAllByRole('checkbox')).toHaveLength(1);
      await act(async () => {
        await fireEvent.press(view.getByLabelText(label));
      });
      await act(async () => {
        activateApproval(view.getByText('Sign with PIN'));
      });
      expect(reads).toHaveLength(1);
      if (untick) {
        await act(async () => {
          await fireEvent.press(view.getByLabelText(label));
        });
      }
      for (const resolve of [...reads]) {
        await act(async () => resolve(true));
      }
    };

    it('unticked during the read: the auth modal stays closed', async () => {
      await pressSignDuringRead(true);
      expect(mockModalProps.visible).toBe(false);
      expect(mockModalProps.request).toBeNull();
      expect(mockOpenedRequests).toHaveLength(0);
    });

    it('left ticked: the auth modal opens', async () => {
      await pressSignDuringRead(false);
      expect(mockModalProps.visible).toBe(true);
      expect(mockOpenedRequests).toHaveLength(1);
    });
  }
);
