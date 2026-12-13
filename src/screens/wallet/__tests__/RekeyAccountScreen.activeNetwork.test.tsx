/**
 * Rekey works on the active network: no network picker, the lookup runs on
 * the active network, and a lookup that failed or came back unavailable shows
 * "Couldn't check rekey status on {name}" with Retry and offers no rekey flow.
 * The header names the network on every flow.
 */

import React from 'react';
import { render, fireEvent, act } from '@testing-library/react-native';
import { AccountType } from '@/types/wallet';

// ---------------------------------------------------------------------------
// Fixtures (mock-prefixed so jest.mock factories may close over them).
// ---------------------------------------------------------------------------
const mockSourceAccount = {
  id: 'src',
  address: 'SOURCE_ADDR',
  label: 'Source Account',
  type: AccountType.STANDARD,
};
const mockTargetAccount = {
  id: 'tgt',
  address: 'TARGET_ADDR',
  label: 'Target Account',
  type: AccountType.STANDARD,
};

const mockLoadAccountBalance = jest.fn(async () => {});
const mockRefresh = jest.fn(async () => {});
const mockWalletState: {
  wallet: {
    accounts: {
      id: string;
      address: string;
      type: AccountType;
      label?: string;
      originalOwner?: boolean;
      derivedFrom?: { accountId: string; address: string };
    }[];
  };
  loadAccountBalance: typeof mockLoadAccountBalance;
  refresh: typeof mockRefresh;
} = {
  wallet: { accounts: [mockSourceAccount, mockTargetAccount] },
  loadAccountBalance: mockLoadAccountBalance,
  refresh: mockRefresh,
};
// The Falcon self-test state, and the shared run the screen starts on mount.
let mockFalconState = 'idle';
const mockStartSelfTest = jest.fn(async () => true);
// A signer (airgap) device: no post-quantum upgrade or repair, no self-test.
let mockSignerMode = false;
const mockRepairCandidate = jest.fn(
  async (_account: unknown, _address: string) => false
);
const mockRestoreSigner = jest.fn(
  async (_id: string, _networkId: string, _address: string) => ({})
);
let mockRekeyInfo: { isRekeyed: boolean; authAddress?: string } = {
  isRekeyed: false,
  authAddress: undefined,
};
// TASK-425 U3: which REKEYED records hold their own secret.
const mockProbe = jest.fn(async (_id: string) => false);
const mockGetPrivateKey = jest.fn(async (_id: string): Promise<Uint8Array> => {
  throw new Error('no key');
});
let mockFocused = true;
let mockAuthState = { isAuthenticated: true, isLocked: false };

function mockUseWalletStore(selector: (state: unknown) => unknown) {
  return selector(mockWalletState);
}
mockUseWalletStore.getState = () => mockWalletState;
mockUseWalletStore.setState = jest.fn();

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------
jest.mock('@/store/walletStore', () => ({
  useWalletStore: mockUseWalletStore,
}));

jest.mock('@/services/secure/falcon/falconReady', () => ({
  startFalconSelfTest: () => mockStartSelfTest(),
}));

// The chat key offer has its own tests.
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => false,
}));

jest.mock('@/store/remoteSignerStore', () => ({
  useIsSignerMode: () => mockSignerMode,
}));

jest.mock('@/hooks/useFalconReadyState', () => ({
  useFalconReadyState: () => mockFalconState,
}));

jest.mock('@/services/wallet/postQuantumUpgrade', () => ({
  postQuantumRepairCandidate: (account: unknown, address: string) =>
    mockRepairCandidate(account, address),
  restorePostQuantumSigner: (id: string, networkId: string, address: string) =>
    mockRestoreSigner(id, networkId, address),
}));

// The lookup answers per network: each network has its own rekey state.
const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
let mockActiveNetwork = ALGO;
const mockLookup = jest.fn(
  async (
    _networkId: string,
    _address: string
  ): Promise<{
    isRekeyed: boolean;
    authAddress?: string;
    unavailable?: boolean;
  }> => mockRekeyInfo
);
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getAccountRekeyInfo: (address: string) => mockLookup(networkId, address),
    }),
  },
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockActiveNetwork,
}));

jest.mock('@/services/transactions', () => ({
  TransactionService: {
    // No validation errors → the proceed button is enabled and handleProceed
    // reaches its confirmation Alert.
    validateRekeyTransaction: jest.fn(async () => []),
  },
}));

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { updateAccountMetadata: jest.fn(async () => {}) },
}));

jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    probeSecretPresenceStrict: (id: string) => mockProbe(id),
    getPrivateKey: (id: string) => mockGetPrivateKey(id),
  },
}));

const mockRekeyToAirgap = jest.fn();
const mockRekeyToLedger = jest.fn();
jest.mock('@/services/wallet/rekeyManager', () => ({
  __esModule: true,
  default: {
    rekeyToAirgap: (...args: unknown[]) => mockRekeyToAirgap(...args),
    rekeyToLedger: (...args: unknown[]) => mockRekeyToLedger(...args),
  },
}));

jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({
    cleanup: jest.fn(),
    resetAfterDismiss: jest.fn(),
  }),
}));

jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: mockAuthState }),
}));

jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

const mockNavigation = {
  goBack: jest.fn(),
  getParent: () => ({ navigate: jest.fn() }),
};
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: { accountId: 'src' } }),
  useNavigation: () => mockNavigation,
  useIsFocused: () => mockFocused,
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));

// Only the header's right side, where the network badge sits.
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: ({ rightAction }: { rightAction?: React.ReactNode }) =>
    rightAction ?? null,
}));
jest.mock('@/components/account/AccountAvatar', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/ledger/RekeyToLedger', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/rekey/AirgapVerificationFlow', () => {
  const { Pressable, Text } = require('react-native');
  return {
    __esModule: true,
    default: ({
      onVerificationSuccess,
    }: {
      onVerificationSuccess: () => void;
    }) => (
      <Pressable
        testID="airgap-verify-ok"
        onPress={() => onVerificationSuccess()}
      >
        <Text>verified</Text>
      </Pressable>
    ),
  };
});

jest.mock('@/components/UnifiedTransactionAuthModal', () => ({
  __esModule: true,
  default: () => null,
}));

import { Alert } from 'react-native';
import RekeyAccountScreen from '../RekeyAccountScreen';

const FALCON_ADDR = 'FALCON_ADDR';
const mockFalconAccount = {
  id: 'falcon',
  address: FALCON_ADDR,
  label: 'Post-quantum key',
  type: AccountType.FALCON,
};
const settle = () => act(async () => {});
const PICKER_TEXT =
  'Select the network where the rekey operation will be performed';

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockActiveNetwork = ALGO;
  mockWalletState.wallet = {
    accounts: [mockSourceAccount, mockTargetAccount, mockFalconAccount],
  };
  mockRekeyInfo = { isRekeyed: false, authAddress: undefined };
  mockLookup.mockReset();
  // Rekeyed to the Falcon key on Algorand, not rekeyed on Voi.
  mockLookup.mockImplementation(async (networkId: string) =>
    networkId === ALGO
      ? { isRekeyed: true, authAddress: FALCON_ADDR }
      : { isRekeyed: false }
  );
  mockProbe.mockReset();
  mockProbe.mockResolvedValue(false);
  mockGetPrivateKey.mockReset();
  mockGetPrivateKey.mockRejectedValue(new Error('no key'));
  mockAuthState = { isAuthenticated: true, isLocked: false };
  mockFalconState = 'idle';
  mockSignerMode = false;
  mockRepairCandidate.mockReset();
  mockRepairCandidate.mockResolvedValue(false);
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('reads the rekey on the active network and offers Remove there, with no picker', async () => {
  const screen = await render(<RekeyAccountScreen />);
  await settle();
  expect(screen.getByText(`Currently rekeyed to: ${FALCON_ADDR}`)).toBeTruthy();
  expect(screen.getByText('Remove Rekey (Return to Self)')).toBeTruthy();
  expect(screen.queryByText(PICKER_TEXT)).toBeNull();
  expect(screen.queryByText('Voi Network')).toBeNull();
  const looked = mockLookup.mock.calls.map(([networkId]) => networkId);
  expect(looked.length).toBeGreaterThan(0);
  expect(looked.every((networkId) => networkId === ALGO)).toBe(true);
});

it('on Voi, where it is not rekeyed, reads Voi and offers no Remove', async () => {
  mockActiveNetwork = VOI;
  const screen = await render(<RekeyAccountScreen />);
  await settle();
  expect(screen.queryByText(/Currently rekeyed to/)).toBeNull();
  expect(screen.queryByText('Remove Rekey (Return to Self)')).toBeNull();
  expect(screen.getByText('Rekey Method')).toBeTruthy();
  const looked = mockLookup.mock.calls.map(([networkId]) => networkId);
  expect(looked.every((networkId) => networkId === VOI)).toBe(true);
});

it.each([
  [
    'a failed lookup',
    () => mockLookup.mockRejectedValue(new Error('algod down')),
  ],
  [
    'an unavailable answer',
    () => mockLookup.mockResolvedValue({ isRekeyed: false, unavailable: true }),
  ],
])(
  '%s shows the unknown status with Retry and no rekey flow',
  async (_name, arrange) => {
    arrange();
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(
      screen.getByText("Couldn't check rekey status on Algorand")
    ).toBeTruthy();
    expect(screen.getByText('Retry')).toBeTruthy();
    expect(screen.queryByText('Rekey Method')).toBeNull();
    expect(screen.queryByText('Rekey to Wallet Account')).toBeNull();
    expect(screen.queryByText('Remove Rekey (Return to Self)')).toBeNull();
    expect(screen.queryByText('Select New Signing Account')).toBeNull();
    expect(screen.getByText('Rekey Account')).toBeDisabled();
  }
);

it('Retry runs the lookup again and offers the flows once it succeeds', async () => {
  mockLookup.mockRejectedValueOnce(new Error('algod down'));
  const screen = await render(<RekeyAccountScreen />);
  await settle();
  expect(
    screen.getByText("Couldn't check rekey status on Algorand")
  ).toBeTruthy();
  const before = mockLookup.mock.calls.length;
  await fireEvent.press(screen.getByText('Retry'));
  await settle();
  expect(mockLookup.mock.calls.length).toBe(before + 1);
  expect(
    screen.queryByText("Couldn't check rekey status on Algorand")
  ).toBeNull();
  expect(screen.getByText('Rekey Method')).toBeTruthy();
  expect(screen.getByText('Remove Rekey (Return to Self)')).toBeTruthy();
});

describe('the header names the network', () => {
  const AIRGAP = {
    id: 'air',
    address: 'AIR_ADDR',
    label: 'Signer',
    type: AccountType.REMOTE_SIGNER,
  };

  it.each([
    ['standard', 'Rekey to Wallet Account'],
    ['Ledger', 'Rekey to Ledger Device'],
    ['airgap', 'Rekey to Airgap Signer'],
    ['reverse', 'Remove Rekey (Return to Self)'],
  ])('on the %s flow', async (_flow, option) => {
    mockWalletState.wallet = {
      accounts: [
        mockSourceAccount,
        mockTargetAccount,
        mockFalconAccount,
        AIRGAP,
      ],
    };
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await fireEvent.press(screen.getByText(option));
    await settle();
    expect(screen.getByLabelText('Network: Algorand')).toBeTruthy();
  });

  it('names Voi when Voi is active', async () => {
    mockActiveNetwork = VOI;
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.getByLabelText('Network: Voi Network')).toBeTruthy();
    expect(screen.queryByLabelText('Network: Algorand')).toBeNull();
  });
});

describe('airgap verification belongs to one network', () => {
  const AIRGAP = {
    id: 'air',
    address: 'AIR_ADDR',
    label: 'Signer',
    type: AccountType.REMOTE_SIGNER,
  };
  const VERIFIED = 'Device verified! You can now proceed with the rekey.';

  it('a network change resets it, and the submit asks to verify again', async () => {
    mockActiveNetwork = VOI;
    mockLookup.mockImplementation(async () => ({ isRekeyed: false }));
    mockWalletState.wallet = {
      accounts: [mockSourceAccount, mockTargetAccount, AIRGAP],
    };
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await fireEvent.press(screen.getByText('Rekey to Airgap Signer'));
    await settle();
    await fireEvent.press(screen.getByText('Signer'));
    await fireEvent.press(screen.getByText('Verify Airgap Signer'));
    await settle();
    await fireEvent.press(screen.getByTestId('airgap-verify-ok'));
    await settle();
    expect(screen.getByText(VERIFIED)).toBeTruthy();
    expect(screen.queryByText('Verify Airgap Signer')).toBeNull();

    mockActiveNetwork = ALGO;
    await screen.rerender(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryByText(VERIFIED)).toBeNull();
    expect(screen.queryByTestId('airgap-verify-ok')).toBeNull();
    await fireEvent.press(screen.getByText('Verify Airgap Signer'));
    await settle();
    // Verification again, never the rekey itself.
    expect(screen.getByTestId('airgap-verify-ok')).toBeTruthy();
    expect(mockRekeyToAirgap).not.toHaveBeenCalled();
  });
});
