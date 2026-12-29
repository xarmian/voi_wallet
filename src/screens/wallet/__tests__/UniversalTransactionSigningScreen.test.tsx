import { expectNoticeSurface } from '@/components/common/__tests__/expectNoticeSurface';
import { activateApproval } from './helpers/activateApproval';
import { chainIdFor, NETWORK_CONFIGURATIONS } from '@/services/network/config';
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * TASK-259 — what the signing-review screen SHOWS must equal what gets signed.
 *
 * The defects these tests pin:
 *   1. `txnAny.assetIndex` does not exist in algosdk v3 (it lives on
 *      `txn.assetTransfer.assetIndex`), so `assetId` was always undefined and a
 *      10 USDC transfer rendered as "10 ALGO" — the network currency.
 *   2. ASA metadata was resolved (when at all) against the ACTIVE network.
 *      WalletConnect never calls `switchNetwork`, so reviewing an Algorand
 *      request on a Voi-active wallet read the wrong chain's asset params.
 *   3. amounts were narrowed through `Number()`, so a uint64 above
 *      MAX_SAFE_INTEGER could display something other than the signed bytes.
 *   4. the screen named ONE account while an ARC-0001 group may span several.
 *   5. an unrecognized chain HID the network section instead of warning.
 *
 * Nothing cryptographic is mocked: the transactions are real algosdk v3 objects
 * built from real deterministic fixture accounts. Only leaf transports
 * (algod asset params, wallet storage, the signing-route lookup) are stubbed.
 * No mnemonic or secret key is logged.
 */

import React from 'react';
import {
  Alert,
  AppState,
  Pressable,
  StyleSheet,
  TouchableOpacity,
  type AppStateStatus,
} from 'react-native';
import {
  render,
  waitFor,
  fireEvent,
  act,
  cleanup,
} from '@testing-library/react-native';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';

import { makeAccount } from '@/__tests__/fixtures/algorand';
import {
  NetworkId,
  TransactionMaybeSubmittedError,
  TransactionPendingError,
} from '@/types/network';
import { truncateAddress } from '@/services/walletconnect/utils';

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
let mockHasPin = true;
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    authState: {
      isLocked: mockLocked,
      isAuthenticated: !mockLocked,
      biometricEnabled: mockBiometricEnabled,
      hasPin: mockHasPin,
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
    checkPin: require('@/__tests__/fixtures/checkPinMock').checkPinMock,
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
    onSuccess?: () => Promise<void>;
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

// The real styles hook over the mocked light theme, so the button styles render.
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: jest.requireActual('@/hooks/useThemedStyles')
    .useThemedStyles,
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

import { useNetworkStore } from '@/store/networkStore';
import UniversalTransactionSigningScreen from '../UniversalTransactionSigningScreen';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const USDC = 31566704n;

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

function axfer(
  networkId: NetworkId,
  sender: string,
  assetIndex: bigint,
  amount: bigint
): algosdk.Transaction {
  return algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender,
    receiver: sender,
    amount,
    assetIndex,
    suggestedParams: paramsFor(networkId),
  });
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
  } = options;
  const chainId = chainIdOverride ?? chainIdOf(networkId);

  const params: Record<string, unknown> = {
    transactions: entries.map((e) => e.txn),
    account: walletAccount(reviewedAccount.label, reviewedAccount.address),
    networkId,
    chainId,
    title: 'WalletConnect Request',
    callbackId,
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
  mockLocked = false;
  mockRealController = undefined;
  mockBiometricEnabled = false;
  mockHasPin = true;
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

// ===========================================================================

describe('UniversalTransactionSigningScreen — asset display', () => {
  it('renders a 10 USDC Algorand transfer as USDC while the wallet is on Voi', async () => {
    const owner = makeAccount('display-usdc').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };
    // Resolved on the TRANSACTION's network. The Voi entry is a decoy: if the
    // screen resolved against the active network it would pick this up.
    mockAssetParams[ALGO] = {
      [USDC.toString()]: { decimals: 6, unitName: 'USDC' },
    };
    mockAssetParams[VOI] = {
      [USDC.toString()]: { decimals: 2, unitName: 'WRONG' },
    };

    // An in-app request: a WalletConnect one for Algorand shows the
    // switch-or-reject row while Voi is active, not this content.
    const txn = axfer(ALGO, owner, USDC, 10_000_000n);
    const screen = await renderScreen({
      networkId: ALGO,
      entries: [{ txn: b64(txn) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
      walletConnect: false,
    });

    await waitFor(() => {
      expect(screen.getByText('10 USDC')).toBeTruthy();
    });
    // The old bug rendered the ASA amount with the network's native symbol.
    expect(screen.queryByText('10 ALGO')).toBeNull();
    expect(mockGetCachedAssetParams).toHaveBeenCalledWith(ALGO, 31566704);
    expect(mockGetCachedAssetParams).not.toHaveBeenCalledWith(
      VOI,
      expect.anything()
    );
  });

  it('uses the asset decimals, not a hardcoded 1e6', async () => {
    const owner = makeAccount('display-decimals').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };
    mockAssetParams[VOI] = { '777': { decimals: 2, unitName: 'CENT' } };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(axfer(VOI, owner, 777n, 12_345n)) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
    });

    // 12345 base units at 2 decimals = 123.45, NOT 0.012345.
    await waitFor(() => {
      expect(screen.getByText('123.45 CENT')).toBeTruthy();
    });
  });

  it('never falls back to the network currency when metadata is unavailable', async () => {
    const owner = makeAccount('display-unknown-asset').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };
    // No params registered -> getCachedAssetParams resolves null.

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(axfer(VOI, owner, 4242n, 5_000_000n)) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
    });

    await waitFor(() => {
      expect(screen.getByText('5000000 base units of ASA #4242')).toBeTruthy();
    });
    // The active lie this task removes: an ASA amount labelled with the
    // network's own currency.
    expect(screen.queryByText('5 VOI')).toBeNull();
  });

  it('displays a uint64 amount above MAX_SAFE_INTEGER exactly', async () => {
    const owner = makeAccount('display-uint64').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };
    mockAssetParams[VOI] = { '9001': { decimals: 0, unitName: 'BIG' } };

    // Well beyond 2^53; a Number() narrowing anywhere would round this.
    const amount = 18446744073709551615n;
    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(axfer(VOI, owner, 9001n, amount)) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
    });

    await waitFor(() => {
      expect(screen.getByText(`${amount.toString()} BIG`)).toBeTruthy();
    });
  });

  it('labels a native payment with the transaction network currency', async () => {
    const owner = makeAccount('display-native').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };
    // A WalletConnect request is reviewed while its network is active.
    useNetworkStore.setState({ currentNetwork: ALGO });

    const screen = await renderScreen({
      networkId: ALGO,
      entries: [{ txn: b64(pay(ALGO, owner, 1_500_000)) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
    });

    await waitFor(() => {
      expect(screen.getByText('1.5 ALGO')).toBeTruthy();
    });
  });

  /** Hold the lookup of one asset until the returned function answers it. */
  const holdLookup = (heldId: number) => {
    let release!: (params: AssetParamsStub | null) => void;
    const held = new Promise<AssetParamsStub | null>((resolve) => {
      release = resolve;
    });
    mockGetCachedAssetParams.mockImplementation(
      async (networkId: string, assetId: number) =>
        assetId === heldId
          ? held
          : (mockAssetParams[networkId]?.[String(assetId)] ?? null)
    );
    return release;
  };

  it('shows each amount as its own lookup answers, without holding back Sign', async () => {
    const owner = makeAccount('display-one-slow').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };
    mockAssetParams[VOI] = { '777': { decimals: 2, unitName: 'CENT' } };
    const release = holdLookup(888);

    const screen = await renderScreen({
      networkId: VOI,
      entries: [
        { txn: b64(axfer(VOI, owner, 888n, 5_000_000n)) },
        { txn: b64(axfer(VOI, owner, 777n, 12_345n)) },
      ],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
    });

    await waitFor(() => {
      expect(screen.getByText('123.45 CENT')).toBeTruthy();
      expect(
        screen.getByRole('button', { name: /^Sign(?: with .+)?$/ })
      ).toBeEnabled();
    });
    expect(screen.getByText('5000000 base units of ASA #888')).toBeTruthy();
    expect(screen.queryByText('…')).toBeNull();

    await act(async () => release({ decimals: 6, unitName: 'SLOW' }));

    expect(screen.getByText('5 SLOW')).toBeTruthy();
    expect(screen.queryByText(/base units of ASA/)).toBeNull();
    expect(screen.getByText('123.45 CENT')).toBeTruthy();
  });

  it.each([
    ['an ordinary amount', 5_000_000n, '5 VOI'],
    [
      'an amount above MAX_SAFE_INTEGER',
      18446744073709551615n,
      '18446744073709.551615 VOI',
    ],
  ])(
    'shows %s in exact base units while its lookup never answers',
    async (_label, amount, asNetworkCurrency) => {
      const owner = makeAccount('display-never-answers').addr;
      mockAccounts = [walletAccount('Main', owner)];
      mockRoutes[owner] = { kind: 'software', signingAddress: owner };
      holdLookup(888);

      const screen = await renderScreen({
        networkId: VOI,
        entries: [{ txn: b64(axfer(VOI, owner, 888n, amount)) }],
        approved: [owner],
        reviewedAccount: { address: owner, label: 'Main' },
      });

      await waitFor(() => {
        expect(
          screen.getByText(`${amount.toString()} base units of ASA #888`)
        ).toBeTruthy();
      });
      expect(mockGetCachedAssetParams).toHaveBeenCalledWith(VOI, 888);
      expect(screen.queryByText('…')).toBeNull();
      expect(screen.queryByText(asNetworkCurrency)).toBeNull();
    }
  );

  it('ignores a late answer for the network the review has left', async () => {
    const owner = makeAccount('display-left-network').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };
    let releaseVoi!: (params: AssetParamsStub | null) => void;
    const heldVoi = new Promise<AssetParamsStub | null>((resolve) => {
      releaseVoi = resolve;
    });
    mockGetCachedAssetParams.mockImplementation(async (networkId: string) =>
      networkId === VOI ? heldVoi : { decimals: 6, unitName: 'NEW' }
    );
    const reviewOn = (networkId: NetworkId) => (
      <UniversalTransactionSigningScreen
        navigation={navigationStub}
        route={
          {
            params: {
              transactions: [b64(axfer(networkId, owner, 888n, 5_000_000n))],
              account: walletAccount('Main', owner),
              networkId,
              chainId: chainIdOf(networkId),
            },
          } as never
        }
      />
    );

    const screen = await render(reviewOn(VOI));
    await waitFor(() => {
      expect(mockGetCachedAssetParams).toHaveBeenCalledWith(VOI, 888);
    });
    await screen.rerender(reviewOn(ALGO));
    await waitFor(() => {
      expect(screen.getByText('5 NEW')).toBeTruthy();
    });

    await act(async () => releaseVoi({ decimals: 2, unitName: 'STALE' }));

    expect(screen.getByText('5 NEW')).toBeTruthy();
    expect(screen.queryByText(/STALE/)).toBeNull();
  });
});

describe('UniversalTransactionSigningScreen — signer list', () => {
  it('names EVERY account that will sign, with its signing method', async () => {
    const a = makeAccount('signer-a').addr;
    const b = makeAccount('signer-b').addr;
    mockAccounts = [walletAccount('Alpha', a), walletAccount('Beta', b)];
    mockRoutes[a] = { kind: 'software', signingAddress: a };
    mockRoutes[b] = { kind: 'software', signingAddress: b };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, a, 1)) }, { txn: b64(pay(VOI, b, 2)) }],
      approved: [a, b],
      reviewedAccount: { address: a, label: 'Alpha' },
    });

    await waitFor(() => {
      expect(screen.getAllByText(/Signs with Alpha/).length).toBeGreaterThan(0);
    });
    // The second account is NAMED — the whole point of widening eligibility.
    expect(screen.getAllByText(/Signs with Beta/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Software key/).length).toBe(2);
  });

  it('shows a declined entry as declined, with its reason', async () => {
    const a = makeAccount('signer-declined-a').addr;
    mockAccounts = [walletAccount('Alpha', a)];
    mockRoutes[a] = { kind: 'software', signingAddress: a };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [
        { txn: b64(pay(VOI, a, 1)) },
        // The dApp explicitly asked another wallet to sign this one.
        { txn: b64(pay(VOI, a, 2)), signers: [] },
      ],
      approved: [a],
      reviewedAccount: { address: a, label: 'Alpha' },
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Declined — the dApp asked another wallet to sign/)
      ).toBeTruthy();
    });
  });

  it('declines — visibly — a sender this wallet does not hold', async () => {
    const mine = makeAccount('signer-mine').addr;
    const theirs = makeAccount('signer-theirs').addr;
    mockAccounts = [walletAccount('Alpha', mine)];
    mockRoutes[mine] = { kind: 'software', signingAddress: mine };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [
        { txn: b64(pay(VOI, mine, 1)) },
        { txn: b64(pay(VOI, theirs, 2)) },
      ],
      approved: [mine, theirs],
      reviewedAccount: { address: mine, label: 'Alpha' },
    });

    await waitFor(() => {
      expect(screen.getByText(/does not hold this account/)).toBeTruthy();
    });
  });

  it('surfaces a Ledger signer as Ledger, and its rekey authority', async () => {
    const owner = makeAccount('signer-ledger').addr;
    const device = makeAccount('signer-ledger-device').addr;
    mockAccounts = [walletAccount('Cold', owner)];
    mockRoutes[owner] = {
      kind: 'ledger',
      ledgerAccount: { derivationIndex: 0 },
      signerAddress: device,
      viaRekey: true,
      rekeyedTo: device,
    };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, owner, 1)) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Cold' },
    });

    await waitFor(() => {
      expect(screen.getAllByText(/Ledger/).length).toBeGreaterThan(0);
    });
    expect(screen.getAllByText(/rekeyed to/i).length).toBeGreaterThan(0);
  });

  it('names a post-quantum signer with its post-quantum key, beside the ed25519 entry', async () => {
    const pq = makeAccount('signer-pq').addr;
    const ed = makeAccount('signer-ed').addr;
    mockAccounts = [walletAccount('Quantum', pq), walletAccount('Alpha', ed)];
    mockRoutes[pq] = {
      kind: 'falcon',
      signingAccountId: 'pq',
      signingAddress: pq,
    };
    mockRoutes[ed] = { kind: 'software', signingAddress: ed };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, pq, 1)) }, { txn: b64(pay(VOI, ed, 2)) }],
      approved: [pq, ed],
      reviewedAccount: { address: ed, label: 'Alpha' },
    });

    await waitFor(() => {
      expect(
        screen.getAllByText(/Signs with Quantum .* Post-quantum key/).length
      ).toBeGreaterThan(0);
    });
    expect(
      screen.getAllByText(/Signs with Alpha .* Software key/).length
    ).toBeGreaterThan(0);
    expect(
      screen.queryByText(/WalletConnect signing isn't available/)
    ).toBeNull();
  });

  it('reports that nothing is signable rather than silently signing nothing', async () => {
    const theirs = makeAccount('signer-none').addr;
    mockAccounts = [];

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, theirs, 1)) }],
      approved: [theirs],
      reviewedAccount: { address: theirs, label: 'Ghost' },
    });

    await waitFor(() => {
      expect(
        screen.getByText(/No account in this request can be signed/)
      ).toBeTruthy();
    });
  });
});

// The opacity of the style a button's touchable receives (TouchableOpacity
// for Reject, the Pressable inside the hold button for Sign). TouchableOpacity
// animates its host view toward that opacity with the native driver, which
// never runs under jest, so the host view keeps its mount-time opacity; read
// the style the touchable receives instead.
type FiberLike = {
  elementType: unknown;
  memoizedProps: { style?: unknown } | null;
  return: FiberLike | null;
};
const opacityOf = (button: object) => {
  let fiber = (button as { unstable_fiber: FiberLike | null }).unstable_fiber;
  while (
    fiber &&
    fiber.elementType !== TouchableOpacity &&
    fiber.elementType !== Pressable
  ) {
    fiber = fiber.return;
  }
  if (!fiber) throw new Error('not inside a touchable');
  return StyleSheet.flatten(fiber.memoizedProps?.style as never)?.opacity;
};

describe('UniversalTransactionSigningScreen — airgap signers', () => {
  const X = makeAccount('airgap-sender').addr;
  const Y = makeAccount('airgap-second-sender').addr;
  const AIRGAP = makeAccount('airgap-signer').addr;
  const AIRGAP_2 = makeAccount('airgap-other-signer').addr;
  const MIXED =
    /Declined — one request cannot combine the airgap signer and other signing methods/;
  const HARDWARE =
    /Declined — one request cannot combine hardware and other signing methods/;
  const airgapRoute = (signingAddress: string, rekeyed = true) => ({
    kind: 'remote-signer',
    signingAddress,
    ...(rekeyed ? { rekeyedTo: signingAddress } : {}),
  });
  const software = (address: string) => ({
    kind: 'software',
    signingAddress: address,
  });
  const ledger = (address: string) => ({
    kind: 'ledger',
    ledgerAccount: {},
    signerAddress: address,
    viaRekey: false,
  });
  const review = (
    senders: string[],
    walletConnect = true,
    label = 'Alpha'
  ): ReturnType<typeof renderScreen> =>
    renderScreen({
      networkId: VOI,
      entries: senders.map((sender, i) => ({
        txn: b64(pay(VOI, sender, i + 1)),
      })),
      approved: senders,
      reviewedAccount: { address: senders[0], label },
      walletConnect,
    });

  beforeEach(() => {
    mockAccounts = [walletAccount('Alpha', X), walletAccount('Beta', Y)];
  });

  it.each([
    ['a dApp batch from a rekeyed account', true, true],
    ['an in-app swap from a rekeyed account', false, true],
    ['a dApp batch from an airgap account', true, false],
    ['an in-app swap from an airgap account', false, false],
  ])('lists %s as signed by QR code', async (_name, walletConnect, rekeyed) => {
    mockBiometricEnabled = true;
    if (!rekeyed) mockAccounts[0].type = 'remote_signer';
    mockRoutes[X] = airgapRoute(rekeyed ? AIRGAP : X, rekeyed);
    const screen = await review([X, X], walletConnect);

    const button = await screen.findByRole('button', {
      name: 'Sign with QR code',
    });
    expect(button).toBeEnabled();
    expect(
      screen.getAllByText(/Signs with Alpha .* · Airgap signer \(QR\)/)
    ).toHaveLength(2);
    expect(screen.getByText('Airgap')).toBeTruthy();
    expect(screen.queryAllByText(/rekeyed to/i)).toHaveLength(rekeyed ? 3 : 0);
    expect(screen.queryByText(/Declined/)).toBeNull();
    expect(
      screen.queryByText(/software|\bPIN\b|biometric|Touch ID|Face ID/i)
    ).toBeNull();
    expect(mockModalProps.biometricOnOpen).toBe(false);

    await act(async () => {
      await activateApproval(screen.getByText('Sign with QR code'));
    });
    expect(mockModalProps.visible).toBe(true);
    expect(mockModalProps.request.account.address).toBe(X);
    expect(mockModalProps.request.walletConnectParams).toMatchObject({
      reviewedSigners: [X],
      sequentialSigning: false,
    });
  });

  it('names the QR code on the button when no PIN is set', async () => {
    mockHasPin = false;
    mockRoutes[X] = airgapRoute(AIRGAP);
    const screen = await review([X]);
    expect(await screen.findByText('Sign with QR code')).toBeTruthy();
  });

  it('sizes the button text for the QR code label', async () => {
    mockFontScale = 3.571;
    mockRoutes[X] = airgapRoute(AIRGAP);
    const screen = await review([X]);
    const label = await screen.findByText('Sign with QR code');
    // 4 characters in the 640-point column, less 16 + 8 + 8 on each side.
    expect(label.props.maxFontSizeMultiplier).toBeCloseTo(
      (640 - 64) / (4 * 16 * 0.62),
      5
    );
  });

  it.each([
    ['airgap first, then a software key', airgapRoute(AIRGAP), software(Y)],
    ['a software key first, then airgap', software(X), airgapRoute(AIRGAP)],
    ['airgap first, then a Ledger', airgapRoute(AIRGAP), ledger(Y)],
    ['a Ledger first, then airgap', ledger(X), airgapRoute(AIRGAP)],
  ])('%s: declines the second one', async (_name, first, second) => {
    mockRoutes[X] = first;
    mockRoutes[Y] = second;
    const screen = await review([X, Y]);
    expect(await screen.findByText(MIXED)).toBeTruthy();
    expect(screen.getAllByText(/Signs with Alpha/)).toHaveLength(1);
    expect(screen.queryByText(/Signs with Beta/)).toBeNull();
    expect(screen.queryByText(HARDWARE)).toBeNull();
  });

  it('keeps the message for a Ledger beside a software key', async () => {
    mockRoutes[X] = ledger(X);
    mockRoutes[Y] = software(Y);
    const screen = await review([X, Y]);
    expect(await screen.findByText(HARDWARE)).toBeTruthy();
    expect(screen.queryByText(MIXED)).toBeNull();
  });

  // The app gives each account moved to a signer its own device id, so two
  // accounts on one phone can carry different ones.
  it('signs with two airgap accounts that carry different device ids', async () => {
    mockAccounts = [
      { ...walletAccount('Alpha', AIRGAP), type: 'remote_signer' },
      { ...walletAccount('Beta', AIRGAP_2), type: 'remote_signer' },
    ].map((account, i) => ({ ...account, signerDeviceId: `device-${i}` }));
    mockRoutes[AIRGAP] = airgapRoute(AIRGAP, false);
    mockRoutes[AIRGAP_2] = airgapRoute(AIRGAP_2, false);
    const screen = await review([AIRGAP, AIRGAP_2]);
    expect(await screen.findByText(/Signs with Alpha/)).toBeTruthy();
    expect(screen.getByText(/Signs with Beta/)).toBeTruthy();
    expect(screen.queryByText(/Declined/)).toBeNull();
    expect(screen.getAllByText('Airgap')).toHaveLength(2);
  });
});

describe('UniversalTransactionSigningScreen — approve button', () => {
  const approveButton = (
    screen: Pick<Awaited<ReturnType<typeof render>>, 'getByRole'>
  ) => screen.getByRole('button', { name: /^Sign(?: with .+)?$/ });

  it.each([
    [algosdk.OnApplicationComplete.NoOpOC, 'Call', false],
    [algosdk.OnApplicationComplete.OptInOC, 'Opt in', false],
    [algosdk.OnApplicationComplete.UpdateApplicationOC, 'Update app', true],
    [algosdk.OnApplicationComplete.DeleteApplicationOC, 'Delete app', true],
  ] as const)(
    'shows the full app ID for action %i (%s) and requires acknowledgment only for updates and deletions',
    async (onComplete, action, dangerous) => {
      const sender = makeAccount('app-action').addr;
      mockAccounts = [walletAccount('Main', sender)];
      mockRoutes[sender] = { kind: 'software', signingAddress: sender };
      const appIndex = 12345678901234567890n;
      const txn = algosdk.makeApplicationCallTxnFromObject({
        sender,
        appIndex,
        onComplete,
        suggestedParams: paramsFor(VOI),
      });
      const screen = await renderScreen({
        networkId: VOI,
        entries: [{ txn: b64(txn) }],
        approved: [sender],
        reviewedAccount: { address: sender, label: 'Main' },
      });

      expect(screen.getByText('Action:')).toBeVisible();
      expect(screen.getByText(action)).toBeVisible();
      expect(screen.getByText(`App #${appIndex}`)).toBeVisible();
      const label = 'Acknowledge dangerous transaction warning';
      if (dangerous) {
        expect(approveButton(screen)).toBeDisabled();
        await fireEvent.press(screen.getByLabelText(label));
      } else {
        expect(screen.queryByLabelText(label)).toBeNull();
      }
      await waitFor(() => expect(approveButton(screen)).toBeEnabled());
    }
  );

  it.each([
    [true, 'Freeze'],
    [false, 'Unfreeze'],
  ])(
    'shows who and what an asset freeze (frozen: %s) affects',
    async (frozen, action) => {
      const sender = makeAccount('freeze-authority').addr;
      const target = makeAccount('freeze-target').addr;
      mockAccounts = [walletAccount('Main', sender)];
      mockRoutes[sender] = { kind: 'software', signingAddress: sender };
      const txn = algosdk.makeAssetFreezeTxnWithSuggestedParamsFromObject({
        sender,
        assetIndex: 4242n,
        freezeTarget: target,
        frozen,
        suggestedParams: paramsFor(VOI),
      });
      const screen = await renderScreen({
        networkId: VOI,
        entries: [{ txn: b64(txn) }],
        approved: [sender],
        reviewedAccount: { address: sender, label: 'Main' },
      });

      expect(screen.getByText('Action:')).toBeVisible();
      expect(screen.getByText(action)).toBeVisible();
      expect(screen.getByText('Account:')).toBeVisible();
      expect(screen.getByText(target)).toBeVisible();
      expect(screen.getByText('Asset ID:')).toBeVisible();
      expect(screen.getByText('4242')).toBeVisible();
      expect(screen.queryByText('To:')).toBeNull();
      await waitFor(() => expect(approveButton(screen)).toBeEnabled());
    }
  );

  it('is disabled and dimmed while nothing in the request can be signed', async () => {
    const theirs = makeAccount('approve-dimmed').addr;
    mockAccounts = [];

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, theirs, 1)) }],
      approved: [theirs],
      reviewedAccount: { address: theirs, label: 'Ghost' },
    });

    await waitFor(() => {
      expect(
        screen.getByText(/No account in this request can be signed/)
      ).toBeTruthy();
    });
    const button = approveButton(screen);
    expect(button).toBeDisabled();
    expect(opacityOf(button)).toBe(0.5);
    // Disabled from mount, so the rendered view sits at the dimmed opacity.
    expect(StyleSheet.flatten(button.props.style).opacity).toBe(0.5);
  });

  it('is enabled and not dimmed once the request can be signed', async () => {
    const a = makeAccount('approve-ready').addr;
    mockAccounts = [walletAccount('Alpha', a)];
    mockRoutes[a] = { kind: 'software', signingAddress: a };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, a, 1)) }],
      approved: [a],
      reviewedAccount: { address: a, label: 'Alpha' },
    });

    await waitFor(() => expect(approveButton(screen)).toBeEnabled());
    expect(opacityOf(approveButton(screen))).toBeUndefined();
  });
});

it('keeps the warning tint on the review warning instead of the glass fill', async () => {
  const { lightTheme } = require('@/constants/themes');
  const a = makeAccount('warning-tint').addr;
  mockAccounts = [walletAccount('Alpha', a)];
  mockRoutes[a] = { kind: 'software', signingAddress: a };
  const screen = await renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(pay(VOI, a, 1)) }],
    approved: [a],
    reviewedAccount: { address: a, label: 'Alpha' },
  });

  const warning = await screen.findByText(
    /Carefully review all transaction details/
  );
  expectNoticeSurface(
    warning.parent!,
    lightTheme.colors.warning,
    lightTheme.colors.warningLight
  );
});

describe('UniversalTransactionSigningScreen — reject button', () => {
  it('draws Reject in the body text colour, not the muted one that reads as disabled', async () => {
    const a = makeAccount('reject-colour').addr;
    mockAccounts = [walletAccount('Alpha', a)];
    mockRoutes[a] = { kind: 'software', signingAddress: a };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, a, 1)) }],
      approved: [a],
      reviewedAccount: { address: a, label: 'Alpha' },
    });

    await waitFor(() => expect(screen.getByText('Reject')).toBeTruthy());
    const { lightTheme } = require('@/constants/themes');
    expect(
      StyleSheet.flatten(screen.getByText('Reject').props.style).color
    ).toBe(lightTheme.colors.text);
  });
});

describe('UniversalTransactionSigningScreen — the button bar', () => {
  const renderBar = async (fontScale: number) => {
    mockFontScale = fontScale;
    const a = makeAccount('button-bar').addr;
    mockAccounts = [walletAccount('Alpha', a)];
    mockRoutes[a] = { kind: 'software', signingAddress: a };
    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, a, 1)) }],
      approved: [a],
      reviewedAccount: { address: a, label: 'Alpha' },
    });
    await waitFor(() => expect(screen.getByText('Sign with PIN')).toBeTruthy());
    const labels = [
      screen.getByText('Reject'),
      screen.getByText('Sign with PIN'),
    ];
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

  it('limits the Sign label to the size its longest word fits at, only at large text', async () => {
    const atDefault = await renderBar(1);
    expect(atDefault.labels[1].props.maxFontSizeMultiplier).toBeUndefined();
    await cleanup();

    const enlarged = await renderBar(3.571);
    // 4 characters in the 640-point column, less 16 + 8 + 8 on each side.
    expect(enlarged.labels[1].props.maxFontSizeMultiplier).toBeCloseTo(
      (640 - 64) / (4 * 16 * 0.62),
      5
    );
  });

  describe('while an unlocked review shortens the label to "Sign"', () => {
    let restore: () => void;
    beforeEach(() => {
      const spies = [
        jest.spyOn(reviewGrant, 'isValid').mockReturnValue(true),
        jest.spyOn(reviewGrant, 'isUnspent').mockReturnValue(true),
        jest.spyOn(reviewGrant, 'bind').mockReturnValue(true),
      ];
      restore = () => spies.forEach((spy) => spy.mockRestore());
    });
    afterEach(() => restore());

    const renderShort = async (fontScale: number) => {
      mockFontScale = fontScale;
      const a = makeAccount('button-bar').addr;
      mockAccounts = [walletAccount('Alpha', a)];
      mockRoutes[a] = { kind: 'software', signingAddress: a };
      const screen = await renderScreen({
        networkId: VOI,
        entries: [{ txn: b64(pay(VOI, a, 1)) }],
        approved: [a],
        reviewedAccount: { address: a, label: 'Alpha' },
      });
      await waitFor(() => expect(screen.getByText('Sign')).toBeTruthy());
      return screen;
    };

    it('holds the space of the longer label at large text', async () => {
      const screen = await renderShort(3.571);
      const button = screen.getByRole('button', { name: 'Sign' });
      expect(screen.queryByText('Sign with PIN')).toBeNull();
      const held = screen.getByText('Sign with PIN', {
        includeHiddenElements: true,
      });
      const shown = screen.getByText('Sign');

      expect(held.parent).toBe(button);
      expect(StyleSheet.flatten(held.props.style).opacity).toBe(0);
      expect(StyleSheet.flatten(held.props.style)).not.toHaveProperty(
        'position'
      );
      // Over the held label, not beside it: it takes no space of its own.
      expect(shown.parent!.parent).toBe(button);
      expect(StyleSheet.flatten(shown.parent!.props.style)).toMatchObject(
        StyleSheet.absoluteFill
      );
      // The same cap, so the text doesn't change size with the label.
      expect(shown.props.maxFontSizeMultiplier).toBe(
        held.props.maxFontSizeMultiplier
      );
    });

    it('renders only the short label at the default text size', async () => {
      const screen = await renderShort(1);
      expect(
        screen.queryByText('Sign with PIN', { includeHiddenElements: true })
      ).toBeNull();
      expect(screen.getByText('Sign').parent).toBe(
        screen.getByRole('button', { name: 'Sign' })
      );
    });
  });

  describe('while a signed in-app group is being sent', () => {
    // 11 characters in the 640-point column, less 16 + 8 + 8 on each side.
    const SUBMITTING_FIT = (640 - 64) / (11 * 16 * 0.62);

    /** An in-app review, and a way to hand it a signature that stays sending. */
    const renderInApp = async (fontScale: number, label: string) => {
      mockFontScale = fontScale;
      const a = makeAccount('button-bar').addr;
      mockAccounts = [walletAccount('Alpha', a)];
      mockRoutes[a] = { kind: 'software', signingAddress: a };
      let finish!: () => void;
      mockRegistry = {
        sending: {
          onSuccess: () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        },
      };
      const screen = await renderScreen({
        networkId: VOI,
        entries: [{ txn: b64(pay(VOI, a, 1)) }],
        approved: [a],
        reviewedAccount: { address: a, label: 'Alpha' },
        walletConnect: false,
        callbackId: 'sending',
      });
      await waitFor(() => expect(screen.getByText(label)).toBeEnabled());
      return {
        screen,
        send: () =>
          act(async () => {
            void mockModalProps.onComplete(true, { success: true });
          }),
        finish: () => act(async () => finish()),
      };
    };
    const held = (
      screen: Awaited<ReturnType<typeof renderInApp>>['screen'],
      label: string
    ) => screen.getByText(label, { includeHiddenElements: true });

    // The end of a touch is lost with the view it began on, and the label
    // changes while the finger still holds the button.
    it.each([1, 3.571])(
      'keeps the label it was touched on when the label changes, at text size %s',
      async (fontScale) => {
        const { screen, send, finish } = await renderInApp(
          fontScale,
          'Sign with PIN'
        );
        const button = screen.getByRole('button', { name: 'Sign with PIN' });
        const before = [...button.queryAll((node) => node.type === 'Text')];
        expect(before.length).toBeGreaterThan(0);
        await send();
        const during = button.queryAll((node) => node.type === 'Text');
        expect(during).toHaveLength(before.length);
        during.forEach((node, index) => expect(node).toBe(before[index]));
        await finish();
        const after = button.queryAll((node) => node.type === 'Text');
        after.forEach((node, index) => expect(node).toBe(before[index]));
      }
    );

    it('dims both buttons, and only then', async () => {
      const { screen, send, finish } = await renderInApp(1, 'Sign with PIN');
      const dimmed = () =>
        ['Reject', /^(Sign with PIN|Submitting…)$/].map((label) =>
          opacityOf(screen.getByText(label))
        );
      expect(dimmed()).toEqual([undefined, undefined]);
      await send();
      expect(dimmed()).toEqual([0.5, 0.5]);
      await finish();
      expect(dimmed()).toEqual([undefined, undefined]);
    });

    it('renders only the new label at the default text size', async () => {
      const { screen, send } = await renderInApp(1, 'Sign with PIN');
      await send();
      const shown = screen.getByText('Submitting…');
      expect(shown.parent).toBe(
        screen.getByRole('button', { name: 'Submitting…' })
      );
      expect(shown.props.maxFontSizeMultiplier).toBeUndefined();
      expect(
        screen.queryByText('Sign with PIN', { includeHiddenElements: true })
      ).toBeNull();
    });

    it('keeps the space and size of the longer label at large text', async () => {
      const { screen, send } = await renderInApp(3.571, 'Sign with PIN');
      const { maxFontSizeMultiplier } = screen.getByText('Sign with PIN').props;
      expect(maxFontSizeMultiplier).toBeCloseTo(SUBMITTING_FIT, 5);
      await send();
      const button = screen.getByRole('button', { name: 'Submitting…' });
      const shown = screen.getByText('Submitting…');
      expect(screen.queryByText('Sign with PIN')).toBeNull();
      expect(held(screen, 'Sign with PIN').parent).toBe(button);
      expect(shown.parent!.parent).toBe(button);
      for (const text of [shown, held(screen, 'Sign with PIN')])
        expect(text.props.maxFontSizeMultiplier).toBe(maxFontSizeMultiplier);
    });

    it('holds the space of "Submitting…" from the start when "Sign" is shorter', async () => {
      mockHasPin = false;
      const { screen, send } = await renderInApp(3.571, 'Sign');
      const button = screen.getByRole('button', { name: 'Sign' });
      expect(screen.queryByText('Submitting…')).toBeNull();
      expect(held(screen, 'Submitting…').parent).toBe(button);
      expect(screen.getByText('Sign').props.maxFontSizeMultiplier).toBeCloseTo(
        SUBMITTING_FIT,
        5
      );
      await send();
      const shown = screen.getByText('Submitting…');
      expect(shown.parent).toBe(
        screen.getByRole('button', { name: 'Submitting…' })
      );
      expect(shown.props.maxFontSizeMultiplier).toBeCloseTo(SUBMITTING_FIT, 5);
    });
  });
});

describe('UniversalTransactionSigningScreen — unknown chain', () => {
  it('warns instead of hiding the network section', async () => {
    const owner = makeAccount('chain-unknown').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };

    const screen = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, owner, 1)) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
      chainIdOverride: 'algorand:not-a-chain-we-know',
    });

    await waitFor(() => {
      expect(screen.getByText('Unrecognized network')).toBeTruthy();
    });
    expect(
      screen.getByText(/cannot identify the network these transactions target/)
    ).toBeTruthy();
    // And it must not invent a currency for the amounts.
    expect(screen.queryByText(/ VOI$/)).toBeNull();
  });

  it('names a recognized network normally', async () => {
    const owner = makeAccount('chain-known').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };

    const screen = await renderScreen({
      networkId: ALGO,
      entries: [{ txn: b64(pay(ALGO, owner, 1)) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
    });

    await waitFor(() => {
      expect(screen.getByText('Algorand')).toBeTruthy();
    });
    expect(screen.queryByText('Unrecognized network')).toBeNull();
  });
});

describe('UniversalTransactionSigningScreen — leaving the screen', () => {
  it('tells the caller it left the stack through its onDismiss (TASK-257)', async () => {
    const owner = makeAccount('dismiss').addr;
    mockAccounts = [walletAccount('Main', owner)];
    mockRoutes[owner] = { kind: 'software', signingAddress: owner };
    const onDismiss = jest.fn();
    mockRegistry['cb-dismiss'] = { onDismiss };

    const screen = await renderScreen({
      networkId: ALGO,
      entries: [{ txn: b64(pay(ALGO, owner, 1)) }],
      approved: [owner],
      reviewedAccount: { address: owner, label: 'Main' },
      callbackId: 'cb-dismiss',
    });
    await waitFor(() => {
      expect(screen.getByText('Algorand')).toBeTruthy();
    });
    expect(onDismiss).not.toHaveBeenCalled();

    // Leaving the stack (OS back, swipe-back) reports it once.
    mockBeforeRemove.forEach((listener) => listener());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

// TASK-437 negative control: no request data may be mounted before authentication.
it('shows only the locked request gate and rejects without authentication', async () => {
  mockLocked = true;
  const sender = makeAccount('locked-review').addr.toString();
  mockAccounts = [walletAccount('Private account label', sender)];
  const onReject = jest.fn(async () => {});
  mockRegistry.locked = { onReject } as any;
  const view = await renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(pay(VOI, sender, 12500000, 'Private note')) }],
    approved: [sender],
    reviewedAccount: { address: sender, label: 'Private account label' },
    callbackId: 'locked',
  });
  expect(view.queryByText(/12.5 VOI/)).toBeNull();
  expect(view.queryByText('Private account label')).toBeNull();
  expect(view.queryByText('Private note')).toBeNull();
  expect(view.queryAllByText(truncateAddress(sender))).toHaveLength(0);
  expect(view.getByText('Unlock to review')).toBeTruthy();
  expect(view.getByText('Example dApp')).toBeTruthy();
  expect(view.getByText('example.org')).toBeTruthy();
  expect(view.queryByText(/Signing Accounts/)).toBeNull();
  expect(view.getByText(NETWORK_CONFIGURATIONS[VOI].name)).toBeTruthy();
  await fireEvent.press(view.getByText('Reject'));
  expect(onReject).toHaveBeenCalledTimes(1);
  expect(
    require('@/services/secure/AccountSecureStorage').AccountSecureStorage
      .verifyPin
  ).not.toHaveBeenCalled();
  expect(
    require('@/services/secure/AccountSecureStorage').AccountSecureStorage
      .getBiometricSecret
  ).not.toHaveBeenCalled();
  expect(
    require('expo-local-authentication').authenticateAsync
  ).not.toHaveBeenCalled();
});

it.each(['beforeRemove', 'unmount', 'cancel', 'background'])(
  'clears review keys and hides details on %s (TASK-437)',
  async (exit) => {
    const { reviewGrant } = require('@/services/auth/reviewGrant');
    const { AppLockSignal } = require('@/services/secure/appLockState');
    const { SessionKeyVault } = require('@/services/secure/SessionKeyVault');
    const {
      AccountSecureStorage,
    } = require('@/services/secure/AccountSecureStorage');
    AppLockSignal.setUnlocked(false);
    reviewGrant.revoke();
    AccountSecureStorage.verifyPin.mockResolvedValue(true);
    mockLocked = true;
    const sender = makeAccount('review-lifecycle').addr;
    mockAccounts = [walletAccount('Private review account', sender)];
    const appStateListeners: ((state: AppStateStatus) => void)[] = [];
    const spy = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_event, listener) => {
        appStateListeners.push((state) => listener(state));
        return { remove: jest.fn() };
      });
    const view = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, sender, 12500000)) }],
      approved: [sender],
      reviewedAccount: { address: sender, label: 'Private review account' },
    });
    await act(async () => {
      expect(
        await reviewGrant.unlock('topic-under-test:437', { pin: '123456' })
      ).toBe(true);
    });
    await waitFor(() => expect(view.getByText('12.5 VOI')).toBeTruthy());
    expect(AccountSecureStorage.verifyPin).toHaveBeenCalledTimes(1);
    if (exit === 'beforeRemove')
      await act(() => mockBeforeRemove.forEach((fn) => fn()));
    if (exit === 'unmount') await view.unmount();
    if (exit === 'cancel') await act(() => mockModalProps.onCancel());
    if (exit === 'background')
      await act(() => appStateListeners.forEach((fn) => fn('background')));
    expect(SessionKeyVault.isUnlocked()).toBe(false);
    expect(AppLockSignal.isUnlocked()).toBe(false);
    if (exit !== 'unmount') expect(view.queryByText('12.5 VOI')).toBeNull();
    spy.mockRestore();
  }
);

// TASK-437 (Luna P2): before review is unlocked nothing about the request is
// decoded, fetched or logged — no asset metadata lookup (it logs the asset
// id), no signer-route resolution, no account read.
it('looks nothing up before review is unlocked', async () => {
  jest.restoreAllMocks();
  // jest-expo's AppState.addEventListener returns no subscription; stub it
  // as the lifecycle tests above do.
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(() => ({ remove: jest.fn() }) as any);
  require('@/services/auth/reviewGrant').reviewGrant.revoke();
  require('@/services/secure/appLockState').AppLockSignal.setUnlocked(false);
  mockGetCachedAssetParams.mockClear();
  mockResolveSigningRoute.mockClear();
  mockPreventCapture.mockClear();
  mockEnableAppSwitcherProtection.mockClear();
  mockLocked = true;
  const sender = makeAccount('locked-lookups').addr.toString();
  mockAccounts = [walletAccount('Locked lookups', sender)];
  const wallet = require('@/services/wallet').MultiAccountWalletService;
  const getAllAccounts = jest.spyOn(wallet, 'getAllAccounts');
  const view = await renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(axfer(VOI, sender, USDC, 10000000n)) }],
    approved: [sender],
    reviewedAccount: { address: sender, label: 'Locked lookups' },
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(view.getByText('Unlock to review')).toBeTruthy();
  expect(mockGetCachedAssetParams).not.toHaveBeenCalled();
  expect(mockResolveSigningRoute).not.toHaveBeenCalled();
  expect(getAllAccounts).not.toHaveBeenCalled();
});

// TASK-437 (Luna P2): a WalletConnect review is kept out of screenshots and
// the app-switcher snapshot while mounted; in-app signing is unchanged.
it('guards a WalletConnect review against screen capture and the app switcher', async () => {
  jest.restoreAllMocks();
  // jest-expo's AppState.addEventListener returns no subscription; stub it
  // as the lifecycle tests above do.
  jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation(() => ({ remove: jest.fn() }) as any);
  require('@/services/auth/reviewGrant').reviewGrant.revoke();
  require('@/services/secure/appLockState').AppLockSignal.setUnlocked(false);
  mockGetCachedAssetParams.mockClear();
  mockResolveSigningRoute.mockClear();
  mockPreventCapture.mockClear();
  mockEnableAppSwitcherProtection.mockClear();
  mockLocked = true;
  const sender = makeAccount('capture-guard').addr.toString();
  mockAccounts = [walletAccount('Capture guard', sender)];
  await renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(pay(VOI, sender, 1000000)) }],
    approved: [sender],
    reviewedAccount: { address: sender, label: 'Capture guard' },
  });

  expect(mockPreventCapture).toHaveBeenCalled();
  if (require('react-native').Platform.OS === 'ios') {
    expect(mockEnableAppSwitcherProtection).toHaveBeenCalledTimes(1);
  }
});

// TASK-440 audit #1 (negative control): the old per-kind aggregate kept only
// the FIRST rekey target, so a second, attacker-chosen rekey in the same batch
// was signed under a warning that named the first. Every dangerous operation
// is listed, with its transaction number and full destination.
it('lists every rekey in a batch, each with its transaction and full target', async () => {
  const sender = makeAccount('danger-batch').addr.toString();
  const first = makeAccount('danger-first').addr.toString();
  const attacker = makeAccount('danger-attacker').addr.toString();
  mockAccounts = [walletAccount('Danger batch', sender)];
  const rekeyTo = (to: string, amount: number) =>
    algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender,
      receiver: sender,
      amount,
      rekeyTo: to,
      suggestedParams: paramsFor(VOI),
    });
  const view = await renderScreen({
    networkId: VOI,
    entries: [
      { txn: b64(rekeyTo(first, 1)) },
      { txn: b64(rekeyTo(attacker, 2)) },
    ],
    approved: [sender],
    reviewedAccount: { address: sender, label: 'Danger batch' },
  });

  expect(
    view.getByText(new RegExp(`Transaction 1: REKEYS .*${first}`))
  ).toBeTruthy();
  expect(
    view.getByText(new RegExp(`Transaction 2: REKEYS .*${attacker}`))
  ).toBeTruthy();
});

it.each([true, false])(
  'requires acknowledgment for a chat key self-payment (WalletConnect %s)',
  async (walletConnect) => {
    AppLockSignal.setUnlocked(true);
    const sender = makeAccount('chat-key').addr;
    mockAccounts = [walletAccount('Main', sender)];
    mockRoutes[sender] = { kind: 'software', signingAddress: sender };
    const view = await renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(pay(VOI, sender, 0, 'voi-msg-key:v3:e30=')) }],
      approved: [sender],
      reviewedAccount: { address: sender, label: 'Main' },
      walletConnect,
    });

    expect(
      view.getByText(
        new RegExp(`Transaction 1: CHANGES THE CHAT KEY of ${sender}`)
      )
    ).toBeTruthy();
    await activateApproval(view.getByText('Sign with PIN'));
    expect(mockModalProps.visible).toBe(false);
    await fireEvent.press(
      view.getByLabelText('Acknowledge dangerous transaction warning')
    );
    await activateApproval(view.getByText('Sign with PIN'));
    expect(mockModalProps.visible).toBe(true);
  }
);

// TASK-440 Luna r1 #3/#4: a reconfiguration restates every authority, so only
// the roles that differ from the asset's current holders (read on the bound
// network) are listed, each naming the full affected account. Negative
// control: at 50993c5 all four roles were listed and no lookup was made.
describe('asset reconfiguration review', () => {
  const ASSET = 777n;
  const holders = {
    manager: makeAccount('acfg-manager').addr.toString(),
    reserve: makeAccount('acfg-reserve').addr.toString(),
    freeze: makeAccount('acfg-freeze').addr.toString(),
    clawback: makeAccount('acfg-clawback').addr.toString(),
  };
  const attacker = makeAccount('acfg-attacker').addr.toString();

  const renderReconfig = () => {
    const sender = holders.manager;
    mockAccounts = [walletAccount('Asset manager', sender)];
    const txn = algosdk.makeAssetConfigTxnWithSuggestedParamsFromObject({
      sender,
      assetIndex: ASSET,
      ...holders,
      clawback: attacker,
      strictEmptyAddressChecking: false,
      suggestedParams: paramsFor(VOI),
    });
    return renderScreen({
      networkId: VOI,
      entries: [{ txn: b64(txn) }],
      approved: [sender],
      reviewedAccount: { address: sender, label: 'Asset manager' },
    });
  };

  it('lists only the authority that changes, with the full affected account', async () => {
    mockGetAssetInfo.mockResolvedValue({ params: { ...holders } });
    const view = await renderReconfig();

    expect(
      await view.findByText(
        new RegExp(
          `Transaction 1: ${holders.manager} gives the clawback authority of asset #777 to ${attacker}\\.$`
        )
      )
    ).toBeTruthy();
    expect(view.queryByText(/manager authority/)).toBeNull();
    expect(view.queryByText(/reserve authority/)).toBeNull();
    expect(view.queryByText(/freeze authority/)).toBeNull();
    expect(mockGetAssetInfo).toHaveBeenCalledWith(VOI, 777);
  });

  // Codex pass on 3c5fee0 (HIGH): a pre-signed entry that moves clawback to
  // the attacker, followed by an entry that moves it back, compared each
  // entry to the on-chain snapshot, so the review showed no banner at all.
  // Two entries on one asset now keep every role of the signed one, unverified.
  it('counts a pre-signed reconfiguration earlier in the batch', async () => {
    mockGetAssetInfo.mockResolvedValue({ params: { ...holders } });
    const managerAccount = makeAccount('acfg-manager');
    const sender = holders.manager;
    mockAccounts = [walletAccount('Asset manager', sender)];
    const config = (clawback: string) =>
      algosdk.makeAssetConfigTxnWithSuggestedParamsFromObject({
        sender,
        assetIndex: ASSET,
        ...holders,
        clawback,
        strictEmptyAddressChecking: false,
        suggestedParams: paramsFor(VOI),
      });
    const presigned = Buffer.from(
      config(attacker).signTxn(managerAccount.sk)
    ).toString('base64');
    const view = await renderScreen({
      networkId: VOI,
      entries: [
        { txn: presigned, signers: [] },
        { txn: b64(config(holders.clawback)) },
      ],
      approved: [sender],
      reviewedAccount: { address: sender, label: 'Asset manager' },
    });

    expect(
      await view.findByText(
        new RegExp(
          `Transaction 2: ${sender} gives the clawback authority of asset #777 to ${holders.clawback}\\. .*unverified`
        )
      )
    ).toBeTruthy();
    expect(view.queryByText(/Transaction 1:/)).toBeNull();
  });

  it('keeps every role, marked unverified, when the asset cannot be read', async () => {
    mockGetAssetInfo.mockRejectedValue(new Error('offline'));
    const view = await renderReconfig();

    await waitFor(() => expect(mockGetAssetInfo).toHaveBeenCalled());
    for (const role of ['manager', 'reserve', 'freeze', 'clawback']) {
      expect(
        await view.findByText(
          new RegExp(`gives the ${role} authority of asset #777 .*unverified`)
        )
      ).toBeTruthy();
    }
  });
});

// TASK-453: the modal reports failure as { error }. The alert must carry that
// error's mapped reason, not the generic "Failed to sign transactions".
it('shows the mapped reason when signing fails', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const a = makeAccount('signer-fail').addr;
  mockAccounts = [walletAccount('Alpha', a)];
  mockRoutes[a] = { kind: 'software', signingAddress: a };
  await renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(pay(VOI, a, 1)) }],
    approved: [a],
    reviewedAccount: { address: a, label: 'Alpha' },
  });
  await waitFor(() => expect(mockModalProps).toBeTruthy());

  await act(async () => {
    await mockModalProps.onComplete(false, {
      error: new Error('TransactionPool.Remember: overspend'),
    });
  });

  expect(alert).toHaveBeenLastCalledWith(
    'Not Enough Balance',
    expect.stringContaining("doesn't have enough balance")
  );
  alert.mockRestore();
});

// TASK-453 (Codex pass A #2): this screen only signs, but if the modal ever
// reports a pending or maybe-submitted error, the alert must not call it a
// failure. The send-side cases live in Arc200Confirmation.test.
it.each([
  ['pending', () => new TransactionPendingError('TXID'), 'Not Confirmed Yet'],
  [
    'maybe submitted',
    () => new TransactionMaybeSubmittedError(),
    'May Have Been Sent',
  ],
])('shows a %s send as unsettled, not failed', async (_label, make, title) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const a = makeAccount('signer-unsettled').addr;
  mockAccounts = [walletAccount('Alpha', a)];
  mockRoutes[a] = { kind: 'software', signingAddress: a };
  await renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(pay(VOI, a, 1)) }],
    approved: [a],
    reviewedAccount: { address: a, label: 'Alpha' },
  });
  await waitFor(() => expect(mockModalProps).toBeTruthy());

  await act(async () => {
    await mockModalProps.onComplete(false, { error: make() });
  });

  const [shownTitle, shownMessage] = alert.mock.calls.at(-1)!;
  expect(shownTitle).toBe(title);
  expect(String(shownMessage)).not.toMatch(/fail/i);
  alert.mockRestore();
});

// Real controller at the modal seam: review bytes come from the rendered screen.
jest.mock('@/services/transactions/unifiedSigner', () => ({
  signsSequentially: (request: unknown) =>
    jest
      .requireActual('@/services/transactions/unifiedSigner')
      .signsSequentially(request),
  UnifiedTransactionSigner: {
    getInstance: () => ({
      signTransaction: jest.fn(async (_req, callbacks) =>
        callbacks.onComplete({
          success: true,
          signedTransactions: ['signature'],
        })
      ),
    }),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    on: jest.fn(),
    off: jest.fn(),
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {},
  LedgerAlgorandService: {},
}));
import { reviewGrant, reviewBindingDigest } from '@/services/auth/reviewGrant';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { AppLockSignal } from '@/services/secure/appLockState';

async function renderCapabilityScreen(mint: boolean) {
  AppLockSignal.setUnlocked(true);
  SessionKeyVault.set('fixture', 'pin');
  if (mint) reviewGrant.mintForWaiting(['topic-under-test:437']);
  const a = makeAccount('capability-screen').addr;
  mockAccounts = [walletAccount('Alpha', a)];
  mockRoutes[a] = { kind: 'software', signingAddress: a };
  return renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(pay(VOI, a, 1)) }],
    approved: [a],
    reviewedAccount: { address: a, label: 'Alpha' },
  });
}
afterEach(() => {
  reviewGrant.revoke(false);
  SessionKeyVault.clear();
  AppLockSignal.setUnlocked(false);
});
// DEFECT R1
it.each([false, true])(
  'approveLabelReflectsUnspentCapabilityWithBiometric%s',
  async (biometric) => {
    mockBiometricEnabled = biometric;
    const view = await renderCapabilityScreen(true);
    await waitFor(() => expect(mockResolveSigningRoute).toHaveBeenCalled());
    expect(view.getByText('Sign')).toBeTruthy();
    await act(async () => {
      reviewGrant.leave('topic-under-test:437');
    });
    expect(
      view.getByText(biometric ? 'Sign with Touch ID' : 'Sign with PIN')
    ).toBeTruthy();
  }
);
// DEFECT E8: a consumed but still live grant must not be attached again.
it('spentCapabilityNextApproveUsesFreshAuthentication', async () => {
  const view = await renderCapabilityScreen(true);
  await waitFor(() => expect(mockModalProps).toBeTruthy());
  await activateApproval(view.getByText(/^Sign(?: with .+)?$/));
  const req = mockModalProps.request;
  const digest = reviewBindingDigest({
    networkId: req.networkId,
    txnBytesBase64: req.walletConnectParams.transactions.map(
      (t: { txn: string }) => t.txn
    ),
    signerAddresses: req.walletConnectParams.reviewedSigners,
  });
  expect(digest).not.toBeNull();
  await act(async () => {
    expect(reviewGrant.consume('topic-under-test:437', digest!)).toBe(true);
  });
  await activateApproval(view.getByText(/^Sign(?: with .+)?$/));
  expect(mockModalProps.request.reviewGrantKey).toBeUndefined();
});
// REGRESSION R3 screen side with a non-null matching session binding.
it.each([true, false])(
  'screenBindToConsumeWithMintedCapability%s',
  async (mint) => {
    const { TransactionAuthController } = jest.requireActual(
      '@/services/auth/transactionAuthController'
    );
    mockRealController = new TransactionAuthController();
    const view = await renderCapabilityScreen(mint);
    await waitFor(() => expect(mockResolveSigningRoute).toHaveBeenCalled());
    await activateApproval(view.getByText(/^Sign(?: with .+)?$/));
    const req = mockModalProps.request;
    expect(req.walletConnectParams.sessionBinding).not.toBeNull();
    await mockRealController.initializeSigningFlow(req);
    if (mint) {
      const digest = reviewBindingDigest({
        networkId: req.networkId,
        txnBytesBase64: req.walletConnectParams.transactions.map(
          (t: { txn: string }) => t.txn
        ),
        signerAddresses: req.walletConnectParams.reviewedSigners,
      });
      expect(digest).toBe(mockRealController.getReviewDigest());
      expect(
        await mockModalProps.controller.authenticateWithReviewGrant(
          req.reviewGrantKey
        )
      ).toBe(true);
    } else {
      expect(req.reviewGrantKey).toBeUndefined();
      expect(mockRealController.getState().requiresPin).toBe(true);
      expect(await mockRealController.authenticateWithPin('123456')).toBe(true);
    }
    expect(mockRealController.getState().state).toBe('completed');
  }
);
// DEFECT for authenticating; REGRESSION for signing and processing.
// Unlocked lapsed review closes its modal unless the signer is in flight.
it.each(['authenticating', 'signing', 'processing'])(
  'unlockedLapseRescuesModalWhile%s',
  async (state) => {
    const { TransactionAuthController } = jest.requireActual(
      '@/services/auth/transactionAuthController'
    );
    mockRealController = new TransactionAuthController();
    const cancel = jest.spyOn(mockRealController, 'cancel');
    const view = await renderCapabilityScreen(true);
    await waitFor(() => expect(mockResolveSigningRoute).toHaveBeenCalled());
    await activateApproval(view.getByText(/^Sign(?: with .+)?$/));
    await mockRealController.initializeSigningFlow(mockModalProps.request);
    mockRealController.updateState({ state });
    await act(async () => {
      reviewGrant.leave('topic-under-test:437');
    });
    expect(cancel).toHaveBeenCalledTimes(state === 'authenticating' ? 1 : 0);
    expect(mockModalProps.visible).toBe(state !== 'authenticating');
  }
);

// The in-app review (no walletConnect, no caller callback) falls back to the
// presenting surface's own navigation when rejected.
it('rejects an in-app review through the presenting navigation', async () => {
  const sender = makeAccount('in-app-reject').addr.toString();
  mockAccounts = [walletAccount('In-app account', sender)];
  const view = await renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(pay(VOI, sender, 1000000, 'In-app')) }],
    approved: [sender],
    reviewedAccount: { address: sender, label: 'In-app account' },
    walletConnect: false,
  });
  await fireEvent.press(view.getByText('Reject'));
  expect(
    (navigationStub as unknown as { navigate: jest.Mock }).navigate
  ).toHaveBeenCalledWith('Main', { screen: 'Home' });
});

// The route screen scopes the callback navigation to its own route: once that
// route is gone, a scoped back reports it and dispatches nothing.
it('scopes the callback navigation to the screen route key', async () => {
  const sender = makeAccount('scoped-key').addr.toString();
  mockAccounts = [walletAccount('Scoped account', sender)];
  let received: { goBack(): boolean } | undefined;
  mockRegistry.scoped = {
    onReject: async (nav: { goBack(): boolean }) => {
      received = nav;
    },
  } as any;
  const dispatch = jest.fn();
  const view = await renderScreen({
    networkId: VOI,
    entries: [{ txn: b64(pay(VOI, sender, 1000000, 'Scoped')) }],
    approved: [sender],
    reviewedAccount: { address: sender, label: 'Scoped account' },
    callbackId: 'scoped',
    routeKey: 'sign-route',
    navigation: {
      ...(navigationStub as object),
      getState: () => ({ key: 'stack', routes: [] }),
      dispatch,
    },
  });
  await fireEvent.press(view.getByText('Reject'));
  expect(received?.goBack()).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
});
