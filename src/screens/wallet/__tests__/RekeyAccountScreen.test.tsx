/**
 * TASK-252 — the `isProcessing` guard on RekeyAccountScreen.
 *
 * The bug: `setIsProcessing` was never called, so `isProcessing` was frozen at
 * `false` and the two guards written against it were inert — during an in-flight
 * rekey (a change of signing authority) a user could still change the operation
 * out from under it, and the Ledger picker never entered its busy state. The
 * screen has no network picker now (it rekeys on the active network); the
 * guard these tests probe is the Rekey Method options' `disabled={isProcessing}`.
 *
 * The fix sets `isProcessing` true in `handleStartRekey` BEFORE the auth/signing
 * modal opens — the modal-open span IS the in-flight signing window — and clears
 * it on every exit: a top-level `try/finally` in `handleAuthComplete` (success,
 * every metadata-update catch, the failure Alert, or any throw) AND in
 * `handleAuthCancel`. A permanently-true flag would wedge the screen, so these
 * tests pin both directions: locked while the modal is open, released after
 * success, after error, and after cancellation.
 *
 * This is a guard-state test only — the rekey request, its submission, and
 * signing-authority resolution are exercised by the service-layer rekey suites
 * and are deliberately mocked out here.
 */

import React from 'react';
import { expectNoticeSurface } from '@/components/common/__tests__/expectNoticeSurface';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';
import algosdk from 'algosdk';
import * as addressUtils from '@/utils/address';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { AccountType } from '@/types/wallet';
import { darkTheme, lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';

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
// The request the auth modal was last opened with.
let mockLastRequest: Record<string, any> | null = null;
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
const mockAuthState = {
  isAuthenticated: true,
  isLocked: false,
  biometricEnabled: true,
};
let mockAuthProps: {
  visible: boolean;
  biometricOnOpen?: boolean;
  message?: string;
};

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

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({
      getAccountRekeyInfo: jest.fn(async () => mockRekeyInfo),
    }),
  },
}));

// The screen rekeys on the active network; these tests run on Voi.
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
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

jest.mock('@/services/envoi', () => ({}));

let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));

const mockNavigation = {
  goBack: jest.fn(),
  getParent: () => ({ navigate: jest.fn() }),
};
jest.mock('@react-navigation/native', () => ({
  NavigationContext: require('react').createContext(undefined),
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

jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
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
      targetAccount,
      onVerificationSuccess,
    }: {
      targetAccount: { address: string };
      onVerificationSuccess: () => void;
    }) => (
      <Pressable
        testID="airgap-verify-ok"
        onPress={() => onVerificationSuccess()}
      >
        <Text>{targetAccount.address}</Text>
      </Pressable>
    ),
  };
});

// The real auth modal drives native signing; here it just exposes its
// visibility plus one press target per exit path so a test can complete or
// cancel exactly as the screen's callbacks expect.
// The error the mocked modal reports on failure (TASK-453).
let mockAuthError: Error = new Error('TransactionPool.Remember: overspend');

jest.mock('@/components/UnifiedTransactionAuthModal', () => {
  const { View, Text, Pressable } = require('react-native');
  return {
    __esModule: true,
    default: (
      props: typeof mockAuthProps & {
        request: Record<string, any> | null;
        onComplete: (success: boolean, result?: unknown) => void;
        onCancel: () => void;
      }
    ) => {
      mockAuthProps = props;
      const { visible, request, onComplete, onCancel } = props;
      if (visible) mockLastRequest = request;
      return visible ? (
        <View>
          <Text testID="auth-modal-open">open</Text>
          <Pressable
            testID="auth-complete-success"
            onPress={() => onComplete(true, { transactionId: 'abcdef1234' })}
          >
            <Text>ok</Text>
          </Pressable>
          <Pressable
            testID="auth-complete-error"
            // The real modal reports failure as { error } (TASK-453).
            onPress={() =>
              onComplete(false, {
                error: mockAuthError,
              })
            }
          >
            <Text>err</Text>
          </Pressable>
          <Pressable
            testID="auth-complete-confirmed"
            onPress={() =>
              onComplete(true, { transactionId: 'abcdef1234', confirmed: true })
            }
          >
            <Text>confirmed</Text>
          </Pressable>
          <Pressable
            testID="auth-complete-pending"
            onPress={() =>
              onComplete(true, {
                transactionId: 'abcdef1234',
                confirmed: false,
              })
            }
          >
            <Text>pending</Text>
          </Pressable>
          <Pressable testID="auth-cancel" onPress={() => onCancel()}>
            <Text>cancel</Text>
          </Pressable>
        </View>
      ) : null;
    },
  };
});

import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from 'react-native';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import RekeyAccountScreen from '../RekeyAccountScreen';
import { PENDING_TRANSACTION_ALERT } from '@/utils/errorMapping';
import { MultiAccountWalletService } from '@/services/wallet';
import { POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY } from '@/services/secure/falcon/postQuantum';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const METHOD_WALLET = 'Rekey to Wallet Account';
const METHOD_LEDGER = 'Rekey to Ledger Device';

/** Flush pending effects (rekey-info fetch, async validation). */
const settle = () => act(async () => {});

/** Invoke a button on the most recent Alert.alert call, as the UI would. */
async function pressAlertButton(label: string) {
  const spy = Alert.alert as unknown as jest.Mock;
  const calls = spy.mock.calls;
  const buttons = calls[calls.length - 1][2] as {
    text: string;
    onPress?: () => void;
  }[];
  const button = buttons.find((b) => b.text === label);
  expect(button).toBeDefined();
  await act(() => {
    button!.onPress?.();
  });
}

/**
 * Select the target account and confirm through to the auth modal, leaving the
 * screen in its in-flight state (modal open, isProcessing true).
 */
async function startRekeyToInFlight(
  screen: Awaited<ReturnType<typeof render>>
) {
  await fireEvent.press(screen.getByText('Target Account'));
  // Async validation must resolve (to []) before the proceed button enables.
  await settle();
  await waitFor(() => expect(screen.getByText('Rekey Account')).toBeEnabled());

  await fireEvent.press(screen.getByText('Rekey Account'));
  // handleProceed shows the "Confirm Rekey Operation" alert; confirming it is
  // what calls handleStartRekey → setIsProcessing(true) + opens the modal.
  expect(mockAuthProps.visible).toBe(false);
  await pressAlertButton('Continue');
  expect(screen.getByTestId('auth-modal-open')).toBeTruthy();
}

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockTheme = lightTheme;
  mockWalletState.wallet = { accounts: [mockSourceAccount, mockTargetAccount] };
  mockRekeyInfo = { isRekeyed: false, authAddress: undefined };
  mockProbe.mockReset();
  mockProbe.mockResolvedValue(false);
  mockGetPrivateKey.mockReset();
  mockGetPrivateKey.mockRejectedValue(new Error('no key'));
  mockFocused = true;
  mockAuthState.isLocked = false;
  mockAuthState.biometricEnabled = true;
  mockAuthError = new Error('TransactionPool.Remember: overspend');
  mockFalconState = 'idle';
  mockSignerMode = false;
  mockStartSelfTest.mockClear();
  mockRepairCandidate.mockReset();
  mockRepairCandidate.mockResolvedValue(false);
  mockRestoreSigner.mockReset();
  mockRestoreSigner.mockResolvedValue({});
  mockRefresh.mockClear();
  mockLastRequest = null;
});

afterEach(() => {
  jest.restoreAllMocks();
});

it.each(['android', 'ios'] as const)(
  'uses the platform keyboard behavior for the rekey footer on %s',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    const avoidingView = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
    await render(
      <TabBarInsets bottom={34}>
        <RekeyAccountScreen />
      </TabBarInsets>
    );
    await settle();
    expect(avoidingView.mock.contexts.at(-1)).toMatchObject({
      props: { behavior: os === 'ios' ? 'padding' : 'height' },
    });
  }
);

it.each([true, false])(
  'opens rekey authentication after confirmation with biometrics enabled = %s',
  async (enabled) => {
    mockAuthState.biometricEnabled = enabled;
    const from = makeAddress(1);
    const to = makeAddress(2);
    mockWalletState.wallet.accounts = [
      { ...mockSourceAccount, address: from },
      { ...mockTargetAccount, address: to },
    ];
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockAuthProps.visible).toBe(false);
    await startRekeyToInFlight(screen);
    expect(mockAuthProps).toMatchObject({
      visible: true,
      biometricOnOpen: enabled,
      message: `Authenticate to rekey ${addressUtils.formatAddress(from)} to ${addressUtils.formatAddress(to)}`,
    });
  }
);

describe('RekeyAccountScreen — isProcessing guard (TASK-252)', () => {
  it('leaves the rekey method options enabled before a rekey is started', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    expect(screen.getByText(METHOD_WALLET)).toBeEnabled();
    expect(screen.getByText(METHOD_LEDGER)).toBeEnabled();
  });

  it('disables the rekey method options while a rekey is in flight and re-enables them after completion', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await startRekeyToInFlight(screen);

    // In-flight: the user must not be able to change the operation mid-sign.
    expect(screen.getByText(METHOD_WALLET)).toBeDisabled();
    expect(screen.getByText(METHOD_LEDGER)).toBeDisabled();

    // Signing completes (success path) — the finally releases the guard. The
    // success branch schedules a 3s balance refresh; catch it under fake timers
    // and drop it so nothing leaks past the test.
    jest.useFakeTimers();
    try {
      await act(async () => {
        await fireEvent.press(screen.getByTestId('auth-complete-success'));
      });
      jest.clearAllTimers();
    } finally {
      jest.useRealTimers();
    }

    expect(screen.queryByTestId('auth-modal-open')).toBeNull();
    expect(screen.getByText(METHOD_WALLET)).toBeEnabled();
    expect(screen.getByText(METHOD_LEDGER)).toBeEnabled();
  });

  it('re-enables the rekey method options after a failed completion', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await startRekeyToInFlight(screen);
    expect(screen.getByText(METHOD_LEDGER)).toBeDisabled();

    // The error branch of handleAuthComplete still runs through the finally.
    await act(async () => {
      await fireEvent.press(screen.getByTestId('auth-complete-error'));
    });

    expect(screen.getByText(METHOD_WALLET)).toBeEnabled();
    expect(screen.getByText(METHOD_LEDGER)).toBeEnabled();
  });

  // TASK-453: the failure alert reads the modal's { error }, not a generic
  // "Unknown error occurred".
  it('shows the mapped reason for a failed rekey', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await startRekeyToInFlight(screen);

    await act(async () => {
      await fireEvent.press(screen.getByTestId('auth-complete-error'));
    });

    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Rekey Failed',
      expect.stringContaining("doesn't have enough balance")
    );
  });

  it('re-enables the rekey method options after the auth modal is cancelled', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await startRekeyToInFlight(screen);
    expect(screen.getByText(METHOD_LEDGER)).toBeDisabled();

    // Dismissal is an exit too — a permanently-true flag here would wedge the
    // screen, which is strictly worse than the original inert guard.
    await act(async () => {
      await fireEvent.press(screen.getByTestId('auth-cancel'));
    });

    expect(screen.queryByTestId('auth-modal-open')).toBeNull();
    expect(screen.getByText(METHOD_WALLET)).toBeEnabled();
    expect(screen.getByText(METHOD_LEDGER)).toBeEnabled();
  });
});

describe('RekeyAccountScreen — own-key targets and controllers (TASK-425 U3)', () => {
  // A retained key that reads and is its own: originalOwner alone no longer
  // counts (TASK-425 U4).
  const KEPT = algosdk.generateAccount();
  const KEPT_ADDR = KEPT.addr.toString();
  beforeEach(() => {
    mockGetPrivateKey.mockImplementation(async (id: string) => {
      if (id === 'kept') return KEPT.sk.slice();
      throw new Error('no key');
    });
  });
  const retained = {
    id: 'kept',
    address: KEPT_ADDR,
    label: 'Retained Key',
    type: AccountType.REKEYED,
    originalOwner: true,
  };
  // Probes present, but its key doesn't read (a keyless legacy blob).
  const legacy = {
    id: 'legacy',
    address: 'LEGACY_ADDR',
    label: 'Legacy Blob',
    type: AccountType.REKEYED,
  };
  const keyless = {
    id: 'gone',
    address: 'GONE_ADDR',
    label: 'Keyless Rekeyed',
    type: AccountType.REKEYED,
  };
  const watch = {
    id: 'watch',
    address: 'WATCH_ADDR',
    label: 'Watch Only',
    type: AccountType.WATCH,
  };

  it('lists a REKEYED account whose own key is held as a target, and not one without', async () => {
    mockWalletState.wallet = {
      accounts: [mockSourceAccount, retained, keyless, watch],
    };
    mockProbe.mockImplementation(async (id: string) => id === 'kept');
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    expect(screen.getByText('Retained Key')).toBeTruthy();
    expect(screen.queryByText('Keyless Rekeyed')).toBeNull();
    expect(screen.queryByText('Watch Only')).toBeNull();
    // The source is never its own target: its label shows once, in the header.
    expect(screen.getAllByText('Source Account')).toHaveLength(1);
  });

  it('shows the empty state once no other account holds a key', async () => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, keyless] };
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    expect(
      screen.getByText(
        'No other accounts with a key in this wallet are available for rekeying'
      )
    ).toBeTruthy();
  });

  it('lets a source rekeyed to a retained REKEYED key remove the rekey', async () => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, retained] };
    mockRekeyInfo = { isRekeyed: true, authAddress: KEPT_ADDR };
    mockProbe.mockImplementation(async (id: string) => id === 'kept');
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryAllByText('Remove Rekey')).toHaveLength(0);

    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));
    await settle();

    expect(Alert.alert).not.toHaveBeenCalledWith(
      'Cannot Remove Rekey',
      expect.anything()
    );
    // The reverse flow is entered: its title and proceed button render.
    expect(screen.queryAllByText('Remove Rekey').length).toBeGreaterThan(0);
  });

  it('refuses to remove the rekey when the controller is REKEYED without its key', async () => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, keyless] };
    mockRekeyInfo = { isRekeyed: true, authAddress: 'GONE_ADDR' };
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));

    expect(Alert.alert).toHaveBeenCalledWith(
      'Cannot Remove Rekey',
      'You do not have signing authority for this rekeyed account'
    );
  });

  it('does not offer a REKEYED record whose key does not read as a target', async () => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, legacy] };
    mockProbe.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    expect(screen.queryByText('Legacy Blob')).toBeNull();
  });

  it('refuses to remove a rekey that would return control to a WATCH source', async () => {
    const watchSource = { ...watch, id: 'src', label: 'Source Account' };
    mockWalletState.wallet = { accounts: [watchSource, retained] };
    mockRekeyInfo = { isRekeyed: true, authAddress: KEPT_ADDR };
    mockProbe.mockImplementation(async (id: string) => id === 'kept');
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));

    expect(Alert.alert).toHaveBeenCalledWith(
      'Cannot Remove Rekey',
      "Removing the rekey returns control to this account's own key, which is not in your wallet."
    );
  });

  it('does not refuse Remove Rekey while custody is still being probed', async () => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, retained] };
    mockRekeyInfo = { isRekeyed: true, authAddress: KEPT_ADDR };
    mockProbe.mockImplementation(() => new Promise(() => {}));
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));

    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('drops a selected target whose key a refocus probe no longer finds', async () => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, retained] };
    mockProbe.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await fireEvent.press(screen.getByText('Retained Key'));
    await settle();
    await waitFor(() =>
      expect(screen.getByText('Rekey Account')).toBeEnabled()
    );

    // Leave and return to the screen; the re-probe now finds no key.
    mockFocused = false;
    await screen.rerender(<RekeyAccountScreen />);
    mockProbe.mockResolvedValue(false);
    mockFocused = true;
    await screen.rerender(<RekeyAccountScreen />);
    await settle();

    expect(screen.queryByText('Retained Key')).toBeNull();
    expect(screen.getByText('Rekey Account')).toBeDisabled();
  });

  it('disables Remove Rekey when a refocus probe finds the source key gone', async () => {
    const SRC = algosdk.generateAccount();
    const keptSource = {
      ...retained,
      id: 'src',
      address: SRC.addr.toString(),
      label: 'Source Account',
    };
    const controller = { ...retained, id: 'ctl', label: 'Controller' };
    mockGetPrivateKey.mockImplementation(async (id: string) => {
      if (id === 'src') return SRC.sk.slice();
      if (id === 'ctl') return KEPT.sk.slice();
      throw new Error('no key');
    });
    mockWalletState.wallet = { accounts: [keptSource, controller] };
    mockRekeyInfo = { isRekeyed: true, authAddress: KEPT_ADDR };
    mockProbe.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));
    await settle();
    const proceed = () => screen.getAllByText('Remove Rekey').at(-1)!;
    await waitFor(() => expect(proceed()).toBeEnabled());

    // The source's key goes; the controller's stays.
    mockFocused = false;
    await screen.rerender(<RekeyAccountScreen />);
    mockProbe.mockImplementation(async (id: string) => id === 'ctl');
    mockFocused = true;
    await screen.rerender(<RekeyAccountScreen />);
    await settle();

    expect(proceed()).toBeDisabled();
  });

  // Rekey state is per network: completing a reverse rekey on one network
  // must not persist a type conversion for all of them (TASK-425 U5).
  it('persists no metadata when a reverse rekey completes', async () => {
    const SRC = algosdk.generateAccount();
    const keptSource = {
      ...retained,
      id: 'src',
      address: SRC.addr.toString(),
      label: 'Source Account',
    };
    const controller = { ...retained, id: 'ctl', label: 'Controller' };
    mockGetPrivateKey.mockImplementation(async (id: string) => {
      if (id === 'src') return SRC.sk.slice();
      if (id === 'ctl') return KEPT.sk.slice();
      throw new Error('no key');
    });
    mockWalletState.wallet = { accounts: [keptSource, controller] };
    mockRekeyInfo = { isRekeyed: true, authAddress: KEPT_ADDR };
    mockProbe.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));
    await settle();
    const proceed = () => screen.getAllByText('Remove Rekey').at(-1)!;
    await waitFor(() => expect(proceed()).toBeEnabled());
    await fireEvent.press(proceed());
    await pressAlertButton('Remove Rekey');
    expect(screen.getByTestId('auth-modal-open')).toBeTruthy();

    jest.useFakeTimers();
    try {
      await act(async () => {
        await fireEvent.press(screen.getByTestId('auth-complete-success'));
      });
      jest.clearAllTimers();
    } finally {
      jest.useRealTimers();
    }

    expect(
      jest.mocked(MultiAccountWalletService.updateAccountMetadata)
    ).not.toHaveBeenCalled();
  });

  // TASK-453 (Codex pass A #3): the authority tip is for an on-chain authority
  // rejection only, never for a failed biometric/PIN authentication.
  it.each([
    [
      'should have been authorized by XYZ but was actually authorized by ABC',
      true,
    ],
    ['Biometric authentication failed', false],
  ])(
    'reverse-rekey failure "%s" shows the authority tip: %s',
    async (raw, tip) => {
      mockAuthError = new Error(raw);
      const SRC = algosdk.generateAccount();
      const keptSource = {
        ...retained,
        id: 'src',
        address: SRC.addr.toString(),
        label: 'Source Account',
      };
      const controller = { ...retained, id: 'ctl', label: 'Controller' };
      mockGetPrivateKey.mockImplementation(async (id: string) => {
        if (id === 'src') return SRC.sk.slice();
        if (id === 'ctl') return KEPT.sk.slice();
        throw new Error('no key');
      });
      mockWalletState.wallet = { accounts: [keptSource, controller] };
      mockRekeyInfo = { isRekeyed: true, authAddress: KEPT_ADDR };
      mockProbe.mockResolvedValue(true);
      const screen = await render(<RekeyAccountScreen />);
      await settle();
      await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));
      await settle();
      const proceed = () => screen.getAllByText('Remove Rekey').at(-1)!;
      await waitFor(() => expect(proceed()).toBeEnabled());
      await fireEvent.press(proceed());
      await pressAlertButton('Remove Rekey');

      await act(async () => {
        await fireEvent.press(screen.getByTestId('auth-complete-error'));
      });

      const last = jest.mocked(Alert.alert).mock.calls.at(-1)!;
      expect(last[0]).toBe('Remove Rekey Failed');
      expect(String(last[1]).includes('signing authority')).toBe(tip);
    }
  );

  it('re-probes custody when the app unlocks', async () => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, retained] };
    mockAuthState.isLocked = true;
    // Locked: the custody read fails.
    mockProbe.mockRejectedValue(new Error('vault locked'));
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryByText('Retained Key')).toBeNull();

    mockProbe.mockResolvedValue(true);
    mockAuthState.isLocked = false;
    await screen.rerender(<RekeyAccountScreen />);
    await settle();

    expect(screen.getByText('Retained Key')).toBeTruthy();
  });
});

// TASK-452: custody metadata follows a CONFIRMED rekey only. An unconfirmed
// one may never land; signing authority is read from chain state either way.
describe('RekeyAccountScreen — rekey metadata waits for confirmation (TASK-452)', () => {
  const signer = {
    id: 'signer',
    address: 'SIGNER_ADDR',
    label: 'Airgap Phone',
    type: AccountType.REMOTE_SIGNER,
  };

  beforeEach(() => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, signer] };
    mockRekeyToAirgap.mockReset();
    mockRekeyToAirgap.mockImplementation(async (source: { id: string }) => ({
      ...source,
      type: AccountType.REKEYED,
      authAddress: signer.address,
    }));
    jest.mocked(MultiAccountWalletService.updateAccountMetadata).mockClear();
  });

  async function airgapRekeyToAuthModal(
    screen: Awaited<ReturnType<typeof render>>
  ) {
    await fireEvent.press(screen.getAllByText('Rekey to Airgap Signer')[0]);
    await settle();
    // The single signer auto-selects; proceeding first runs verification.
    await waitFor(() =>
      expect(screen.getByText('Verify Airgap Signer')).toBeEnabled()
    );
    await fireEvent.press(screen.getByText('Verify Airgap Signer'));
    await fireEvent.press(screen.getByTestId('airgap-verify-ok'));
    await settle();
    const proceed = () => screen.getAllByText('Rekey to Airgap Signer').at(-1)!;
    await waitFor(() => expect(proceed()).toBeEnabled());
    await fireEvent.press(proceed());
    await pressAlertButton('Continue');
    expect(screen.getByTestId('auth-modal-open')).toBeTruthy();
  }

  async function complete(
    screen: Awaited<ReturnType<typeof render>>,
    testID: string
  ) {
    jest.useFakeTimers();
    try {
      await act(async () => {
        await fireEvent.press(screen.getByTestId(testID));
      });
      jest.clearAllTimers();
    } finally {
      jest.useRealTimers();
    }
  }

  it('requires proof for the airgap source before removing a rekey even after verifying another signer', async () => {
    const source = { ...mockSourceAccount, type: AccountType.REMOTE_SIGNER };
    mockWalletState.wallet = { accounts: [source, mockTargetAccount, signer] };
    mockRekeyInfo = { isRekeyed: true, authAddress: mockTargetAccount.address };
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await fireEvent.press(screen.getByText('Rekey to Airgap Signer'));
    await settle();
    await fireEvent.press(screen.getByText('Verify Airgap Signer'));
    const proof = () => screen.getByTestId('airgap-verify-ok');
    expect(proof()).toHaveTextContent(signer.address);
    await fireEvent.press(proof());
    expect(
      screen.getByText('Device verified! You can now proceed with the rekey.')
    ).toBeTruthy();

    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));
    await settle();
    const verify = screen.getByText('Verify Airgap Signer');
    expect(verify).toBeEnabled();
    expect(
      screen.getByText(
        'This returns signing authority to your airgap signer device. First verify that it can still sign for this account.'
      )
    ).toBeTruthy();
    await fireEvent.press(verify);
    expect(proof()).toHaveTextContent(source.address);
    expect(Alert.alert).not.toHaveBeenCalled();
    await fireEvent.press(proof());
    expect(
      screen.getByText(
        'Device verified! After you remove the rekey, transactions are signed with your airgap signer device via QR codes.'
      )
    ).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();

    await fireEvent.press(screen.getAllByText('Remove Rekey').at(-1)!);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Confirm Reverse Rekey',
      expect.stringContaining(
        'Future transactions must be signed with your airgap signer device via QR codes.'
      ),
      expect.any(Array)
    );
    expect(mockAuthProps.visible).toBe(false);
    await pressAlertButton('Remove Rekey');
    expect(screen.getByTestId('auth-modal-open')).toBeTruthy();
    expect(mockLastRequest).toMatchObject({
      type: 'rekey_reverse',
      rekeyParams: { fromAddress: source.address },
    });
  });

  it('a confirmed airgap rekey writes the custody metadata', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await airgapRekeyToAuthModal(screen);

    await complete(screen, 'auth-complete-confirmed');

    expect(mockRekeyToAirgap).toHaveBeenCalledTimes(1);
    expect(
      jest.mocked(MultiAccountWalletService.updateAccountMetadata)
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'src',
        type: AccountType.REKEYED,
        authAddress: signer.address,
      })
    );
  });

  it('a submitted but unconfirmed airgap rekey writes nothing and shows the pending alert', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await airgapRekeyToAuthModal(screen);

    await complete(screen, 'auth-complete-pending');

    expect(mockRekeyToAirgap).not.toHaveBeenCalled();
    expect(
      jest.mocked(MultiAccountWalletService.updateAccountMetadata)
    ).not.toHaveBeenCalled();
    const titles = jest.mocked(Alert.alert).mock.calls.map((c) => c[0]);
    expect(titles).toContain(PENDING_TRANSACTION_ALERT.title);
    expect(titles).not.toContain('Airgap Rekey Successful');
  });
});

describe('RekeyAccountScreen — Ledger rekey metadata waits for confirmation (TASK-452)', () => {
  const ledger = {
    id: 'ledger',
    address: 'LEDGER_ADDR',
    label: 'Nano X',
    type: AccountType.LEDGER,
    deviceId: 'dev-1',
  };

  beforeEach(() => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, ledger] };
    mockRekeyToLedger.mockReset();
    mockRekeyToLedger.mockImplementation(async (source: { id: string }) => ({
      ...source,
      type: AccountType.REKEYED,
      authAddress: ledger.address,
    }));
    jest.mocked(MultiAccountWalletService.updateAccountMetadata).mockClear();
  });

  async function ledgerRekeyThrough(
    screen: Awaited<ReturnType<typeof render>>,
    testID: string
  ) {
    await fireEvent.press(screen.getByText('Rekey to Ledger Device'));
    await settle();
    const proceed = () => screen.getAllByText('Rekey to Ledger').at(-1)!;
    await waitFor(() => expect(proceed()).toBeEnabled());
    await fireEvent.press(proceed());
    await pressAlertButton('Continue');
    expect(screen.getByTestId('auth-modal-open')).toBeTruthy();
    jest.useFakeTimers();
    try {
      await act(async () => {
        await fireEvent.press(screen.getByTestId(testID));
      });
      jest.clearAllTimers();
    } finally {
      jest.useRealTimers();
    }
  }

  it('a confirmed Ledger rekey writes the custody metadata', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await ledgerRekeyThrough(screen, 'auth-complete-confirmed');

    expect(mockRekeyToLedger).toHaveBeenCalledTimes(1);
    expect(
      jest.mocked(MultiAccountWalletService.updateAccountMetadata)
    ).toHaveBeenCalledWith(expect.objectContaining({ id: 'src' }));
  });

  it('a confirmed Ledger rekey preserves an airgap source rekeyed to a local key', async () => {
    const source = { ...mockSourceAccount, type: AccountType.REMOTE_SIGNER };
    mockWalletState.wallet = { accounts: [source, mockTargetAccount, ledger] };
    mockRekeyInfo = { isRekeyed: true, authAddress: mockTargetAccount.address };
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await ledgerRekeyThrough(screen, 'auth-complete-confirmed');

    expect(mockRekeyToLedger).not.toHaveBeenCalled();
    expect(
      jest.mocked(MultiAccountWalletService.updateAccountMetadata)
    ).not.toHaveBeenCalled();
  });

  it('a submitted but unconfirmed Ledger rekey writes nothing', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await ledgerRekeyThrough(screen, 'auth-complete-pending');

    expect(mockRekeyToLedger).not.toHaveBeenCalled();
    expect(
      jest.mocked(MultiAccountWalletService.updateAccountMetadata)
    ).not.toHaveBeenCalled();
  });
});

describe('RekeyAccountScreen — a post-quantum source', () => {
  it('shows the rekey copy and offers no flow', async () => {
    const { TransactionService } = jest.requireMock(
      '@/services/transactions'
    ) as { TransactionService: { validateRekeyTransaction: jest.Mock } };
    TransactionService.validateRekeyTransaction.mockClear();
    mockWalletState.wallet = {
      accounts: [
        { ...mockSourceAccount, type: AccountType.FALCON },
        mockTargetAccount,
      ],
    };
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    expect(
      screen.getByText("Post-quantum accounts can't be rekeyed yet")
    ).toBeTruthy();
    expect(screen.queryByText('Target Account')).toBeNull();
    expect(screen.queryByText('Rekey Account')).toBeNull();
    expect(screen.queryByText('Rekey to Ledger Device')).toBeNull();
    expect(screen.queryByText('Rekey Method')).toBeNull();
    expect(TransactionService.validateRekeyTransaction).not.toHaveBeenCalled();
    expect(screen.queryByTestId('auth-modal-open')).toBeNull();
  });

  it('a standard source still offers the flow', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(
      screen.queryByText("Post-quantum accounts can't be rekeyed yet")
    ).toBeNull();
    expect(screen.getByText('Target Account')).toBeTruthy();
  });
});

describe('RekeyAccountScreen — upgrade to a post-quantum key', () => {
  const UPGRADE = 'Upgrade to Post-quantum Key';
  const pqSigner = {
    id: 'pq',
    address: 'PQ_SIGNER_ADDR',
    label: 'Old post-quantum key',
    type: AccountType.FALCON,
  };

  const offerIt = () => {
    mockFalconState = 'ready';
  };

  async function completeWith(
    screen: Awaited<ReturnType<typeof render>>,
    testID: string
  ) {
    jest.useFakeTimers();
    try {
      await act(async () => {
        await fireEvent.press(screen.getByTestId(testID));
      });
      jest.clearAllTimers();
    } finally {
      jest.useRealTimers();
    }
  }

  async function upgradeToAuthModal(
    screen: Awaited<ReturnType<typeof render>>
  ) {
    await fireEvent.press(screen.getByText(UPGRADE));
    await settle();
    const proceed = () => screen.getAllByText('Upgrade Account').at(-1)!;
    await waitFor(() => expect(proceed()).toBeEnabled());
    await fireEvent.press(proceed());
    await pressAlertButton('Upgrade');
    expect(screen.getByTestId('auth-modal-open')).toBeTruthy();
  }

  it('mounting starts the shared self-test, and the upgrade is offered once it reads ready', async () => {
    mockFalconState = 'pending';
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockStartSelfTest).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(UPGRADE)).toBeNull();

    mockFalconState = 'ready';
    await screen.rerender(<RekeyAccountScreen />);
    await settle();
    expect(screen.getByText(UPGRADE)).toBeTruthy();
  });

  it('is never offered on a signer device, which starts no self-test', async () => {
    offerIt();
    mockSignerMode = true;
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockStartSelfTest).not.toHaveBeenCalled();
    expect(screen.queryByText(UPGRADE)).toBeNull();
  });

  it('is offered for a standard account that is not rekeyed, with Falcon ready', async () => {
    offerIt();
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.getByText(UPGRADE)).toBeTruthy();
  });

  it.each([
    ['the self-test is still running', () => (mockFalconState = 'pending')],
    ['Falcon is not ready', () => (mockFalconState = 'unavailable')],
    [
      'the account is rekeyed on this network',
      () => {
        offerIt();
        mockRekeyInfo = { isRekeyed: true, authAddress: 'TARGET_ADDR' };
      },
    ],
    [
      'the account is rekeyed without its own key',
      () => {
        offerIt();
        mockWalletState.wallet = {
          accounts: [
            { ...mockSourceAccount, type: AccountType.REKEYED },
            mockTargetAccount,
          ],
        };
      },
    ],
  ])('is not offered when %s', async (_label, arrange) => {
    arrange();
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryByText(UPGRADE)).toBeNull();
  });

  it('confirms with what the upgrade means, then asks the auth modal for the upgrade with no target', async () => {
    offerIt();
    const { TransactionService } = jest.requireMock(
      '@/services/transactions'
    ) as { TransactionService: { validateRekeyTransaction: jest.Mock } };
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    TransactionService.validateRekeyTransaction.mockClear();

    await fireEvent.press(screen.getByText(UPGRADE));
    await settle();
    // Nothing to validate: the target is made by the upgrade.
    expect(TransactionService.validateRekeyTransaction).not.toHaveBeenCalled();
    const proceed = () => screen.getAllByText('Upgrade Account').at(-1)!;
    await waitFor(() => expect(proceed()).toBeEnabled());
    await fireEvent.press(proceed());

    const [title, body] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    expect(title).toBe('Upgrade to a post-quantum key?');
    for (const point of [
      'same recovery phrase',
      'existing backup',
      'Older Voi Wallet versions',
      "can't send from it",
      '3x the network fee',
      'Swaps, claims and the airgap signer',
      "Many dApps don't support post-quantum accounts yet",
      "don't upgrade",
      'new account',
    ]) {
      expect(body).toContain(point);
    }
    expect(mockAuthProps.visible).toBe(false);
    await pressAlertButton('Upgrade');
    expect(mockAuthProps).toMatchObject({
      visible: true,
      biometricOnOpen: true,
      message: 'Authenticate to upgrade SOURCE_ADDR to a post-quantum key',
    });

    expect(mockLastRequest).toEqual(
      expect.objectContaining({
        type: 'rekey',
        networkId: 'voi-mainnet',
        rekeyParams: expect.objectContaining({
          fromAddress: 'SOURCE_ADDR',
          networkId: 'voi-mainnet',
          postQuantumUpgrade: { sourceAccountId: 'src' },
        }),
      })
    );
    expect(mockLastRequest?.rekeyParams).not.toHaveProperty('rekeyToAddress');
  });

  it.each([
    ['auth-complete-confirmed', 'Upgrade Complete'],
    ['auth-complete-pending', PENDING_TRANSACTION_ALERT.title],
    ['auth-complete-error', 'Upgrade Failed'],
  ])('after %s it shows %s and re-reads the wallet', async (testID, title) => {
    offerIt();
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    await upgradeToAuthModal(screen);
    await completeWith(screen, testID);
    expect(jest.mocked(Alert.alert).mock.calls.at(-1)![0]).toBe(title);
    expect(mockRefresh).toHaveBeenCalled();
    expect(
      jest.mocked(MultiAccountWalletService.updateAccountMetadata)
    ).not.toHaveBeenCalled();
  });

  it('enables Upgrade Account when entered while a validation is still running, and a late result changes nothing', async () => {
    offerIt();
    const { TransactionService } = jest.requireMock(
      '@/services/transactions'
    ) as { TransactionService: { validateRekeyTransaction: jest.Mock } };
    // Every standard-flow validation hangs until the test finishes it.
    const pending: ((errors: string[]) => void)[] = [];
    TransactionService.validateRekeyTransaction.mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          pending.push(resolve);
        })
    );
    try {
      const screen = await render(<RekeyAccountScreen />);
      await settle();
      await fireEvent.press(screen.getByText('Target Account'));
      await settle();
      expect(pending.length).toBeGreaterThan(0);

      await fireEvent.press(screen.getByText(UPGRADE));
      await settle();
      const proceed = () => screen.getAllByText('Upgrade Account').at(-1)!;
      await waitFor(() => expect(proceed()).toBeEnabled());

      // The earlier validation answers late, with an error.
      await act(async () => {
        pending.forEach((finish) => finish(['A late validation error']));
      });
      await settle();
      expect(proceed()).toBeEnabled();
      expect(screen.queryByText('A late validation error')).toBeNull();
    } finally {
      TransactionService.validateRekeyTransaction.mockImplementation(
        async () => []
      );
    }
  });

  it('never lists a post-quantum record as a wallet-account target', async () => {
    offerIt();
    mockWalletState.wallet = {
      accounts: [mockSourceAccount, mockTargetAccount, pqSigner],
    };
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.getByText('Target Account')).toBeTruthy();
    expect(screen.queryByText('Old post-quantum key')).toBeNull();
  });
});

describe('RekeyAccountScreen — removing a rekey to a post-quantum key', () => {
  const pqSigner = {
    id: 'pq',
    address: 'PQ_SIGNER_ADDR',
    label: 'Savings key',
    type: AccountType.FALCON,
  };

  it('accepts the post-quantum key as the signer when the account has its own key', async () => {
    mockWalletState.wallet = { accounts: [mockSourceAccount, pqSigner] };
    mockRekeyInfo = { isRekeyed: true, authAddress: 'PQ_SIGNER_ADDR' };
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));
    await settle();
    expect(Alert.alert).not.toHaveBeenCalledWith(
      'Cannot Remove Rekey',
      expect.anything()
    );
    const proceed = () => screen.getAllByText('Remove Rekey').at(-1)!;
    await waitFor(() => expect(proceed()).toBeEnabled());
    await fireEvent.press(proceed());
    expect(mockAuthProps.visible).toBe(false);
    await pressAlertButton('Remove Rekey');
    expect(mockAuthProps).toMatchObject({
      visible: true,
      biometricOnOpen: true,
      message: 'Authenticate to remove the rekey from SOURCE_ADDR',
    });
    expect(mockLastRequest).toEqual(
      expect.objectContaining({
        type: 'rekey_reverse',
        rekeyParams: expect.objectContaining({ fromAddress: 'SOURCE_ADDR' }),
      })
    );
  });

  it("refuses when the account's own key isn't usable", async () => {
    mockWalletState.wallet = {
      accounts: [{ ...mockSourceAccount, type: AccountType.REKEYED }, pqSigner],
    };
    mockRekeyInfo = { isRekeyed: true, authAddress: 'PQ_SIGNER_ADDR' };
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Cannot Remove Rekey',
      "Removing the rekey returns control to this account's own key, which is not in your wallet."
    );
  });
});

describe('RekeyAccountScreen — restoring a missing post-quantum key', () => {
  const RESTORE = 'Restore post-quantum key';

  beforeEach(() => {
    mockFalconState = 'ready';
    mockRekeyInfo = { isRekeyed: true, authAddress: 'MISSING_PQ_ADDR' };
  });

  it("is offered when the account is rekeyed to its own phrase's key and no record holds it, and restores it", async () => {
    mockRepairCandidate.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'src' }),
      'MISSING_PQ_ADDR'
    );

    await fireEvent.press(screen.getByText(RESTORE));
    await pressAlertButton('Restore');
    await settle();

    expect(mockRestoreSigner).toHaveBeenCalledWith(
      'src',
      'voi-mainnet',
      'MISSING_PQ_ADDR'
    );
    expect(mockRefresh).toHaveBeenCalled();
    expect(jest.mocked(Alert.alert).mock.calls.at(-1)![0]).toBe(
      'Post-quantum Key Restored'
    );
  });

  it('is not checked again when a store write gives the same account a new object', async () => {
    mockRepairCandidate.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).toHaveBeenCalledTimes(1);

    // A write elsewhere in the wallet: same account, new objects.
    mockWalletState.wallet = {
      accounts: [{ ...mockSourceAccount }, { ...mockTargetAccount }],
    };
    await screen.rerender(<RekeyAccountScreen />);
    await settle();

    expect(mockRepairCandidate).toHaveBeenCalledTimes(1);
    expect(screen.getByText(RESTORE)).toBeTruthy();
  });

  it('is not offered when the key derives another address', async () => {
    mockRepairCandidate.mockResolvedValue(false);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryByText(RESTORE)).toBeNull();
  });

  it('is not checked on a signer device', async () => {
    mockSignerMode = true;
    mockRepairCandidate.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).not.toHaveBeenCalled();
    expect(screen.queryByText(RESTORE)).toBeNull();
  });

  it('is not checked while the self-test is still running', async () => {
    mockFalconState = 'pending';
    mockRepairCandidate.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).not.toHaveBeenCalled();
    expect(screen.queryByText(RESTORE)).toBeNull();
  });

  it('is not checked when a wallet record holds the auth address', async () => {
    mockRekeyInfo = { isRekeyed: true, authAddress: 'TARGET_ADDR' };
    mockRepairCandidate.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).not.toHaveBeenCalled();
    expect(screen.queryByText(RESTORE)).toBeNull();
  });

  it('is checked and offered for a post-quantum record there whose key is missing, saying so', async () => {
    mockWalletState.wallet = {
      accounts: [
        mockSourceAccount,
        {
          id: 'pq',
          address: 'MISSING_PQ_ADDR',
          label: 'Savings key',
          type: AccountType.FALCON,
        },
      ],
    };
    mockRepairCandidate.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'src' }),
      'MISSING_PQ_ADDR'
    );

    await fireEvent.press(screen.getByText(RESTORE));
    const confirm = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    expect(confirm[0]).toBe('Restore post-quantum key');
    expect(confirm[1]).toMatch(
      /is in this wallet, but its key is missing on this device/
    );
    await pressAlertButton('Restore');
    await settle();
    expect(mockRestoreSigner).toHaveBeenCalledWith(
      'src',
      'voi-mainnet',
      'MISSING_PQ_ADDR'
    );
  });

  it('is checked and offered for a watch account there, saying it will be replaced', async () => {
    mockWalletState.wallet = {
      accounts: [
        mockSourceAccount,
        {
          id: 'w',
          address: 'MISSING_PQ_ADDR',
          label: 'Watching',
          type: AccountType.WATCH,
        },
      ],
    };
    mockRepairCandidate.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).toHaveBeenCalled();

    await fireEvent.press(screen.getByText(RESTORE));
    const confirm = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    expect(confirm[1]).toMatch(/only as a watch account/);
    expect(confirm[1]).toMatch(/Replace it/);
  });

  it('refuses to remove the rekey, saying why, when the controller is here only as a watch account', async () => {
    mockWalletState.wallet = {
      accounts: [
        mockSourceAccount,
        {
          id: 'w',
          address: 'MISSING_PQ_ADDR',
          label: 'Watching',
          type: AccountType.WATCH,
        },
      ],
    };
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await fireEvent.press(screen.getByText('Remove Rekey (Return to Self)'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Cannot Remove Rekey',
      "The account that controls this one is in this wallet only as a watch account, so it can't sign."
    );
  });

  it('is not offered again once a restore has put the key back', async () => {
    mockWalletState.wallet = {
      accounts: [
        mockSourceAccount,
        {
          id: 'pq',
          address: 'MISSING_PQ_ADDR',
          label: 'Savings key',
          type: AccountType.FALCON,
        },
      ],
    };
    mockRepairCandidate.mockResolvedValue(true);
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).toHaveBeenCalledTimes(1);
    // With the key back, a check now says no.
    mockRepairCandidate.mockResolvedValue(false);

    await fireEvent.press(screen.getByText(RESTORE));
    await pressAlertButton('Restore');
    await settle();

    expect(mockRepairCandidate).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(RESTORE)).toBeNull();
  });

  it('drops an offer a check made while a watch replacement was under way, once it succeeds', async () => {
    const watchAt = {
      id: 'w',
      address: 'MISSING_PQ_ADDR',
      label: 'Watching',
      type: AccountType.WATCH,
    };
    mockWalletState.wallet = { accounts: [mockSourceAccount, watchAt] };
    mockRepairCandidate.mockResolvedValue(true);
    let finish: () => void = () => {};
    mockRestoreSigner.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({});
        })
    );
    const screen = await render(<RekeyAccountScreen />);
    await settle();

    await fireEvent.press(screen.getByText(RESTORE));
    await pressAlertButton('Restore');
    // A store refresh lands between the watch delete and the create: nothing
    // is at the address, and the check it starts says yes, after the restore
    // has finished.
    let answerLate: () => void = () => {};
    mockRepairCandidate.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answerLate = () => resolve(true);
        })
    );
    mockWalletState.wallet = { accounts: [mockSourceAccount] };
    await screen.rerender(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).toHaveBeenCalledTimes(2);
    // The restore then succeeds, and a check now says no.
    mockRepairCandidate.mockResolvedValue(false);
    await act(async () => finish());
    await settle();
    await act(async () => answerLate());
    await settle();

    expect(jest.mocked(Alert.alert).mock.calls.at(-1)![0]).toBe(
      'Post-quantum Key Restored'
    );
    expect(screen.queryByText(RESTORE)).toBeNull();
  });

  it('a watch replacement that stopped after removing the watch account says so, and reloads the wallet', async () => {
    mockWalletState.wallet = {
      accounts: [
        mockSourceAccount,
        {
          id: 'w',
          address: 'MISSING_PQ_ADDR',
          label: 'Watching',
          type: AccountType.WATCH,
        },
      ],
    };
    mockRepairCandidate.mockResolvedValue(true);
    mockRestoreSigner.mockRejectedValue(
      new Error(POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY)
    );
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    mockRefresh.mockClear();

    await fireEvent.press(screen.getByText(RESTORE));
    await pressAlertButton('Restore');
    await settle();

    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Restore Failed',
      POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY
    );
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it('checks the offer again after a failed restore, and drops it when the check now says no', async () => {
    mockRepairCandidate.mockResolvedValue(true);
    mockRestoreSigner.mockRejectedValue(new Error('Nothing was changed.'));
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(mockRepairCandidate).toHaveBeenCalledTimes(1);
    // What the failed restore left no longer offers one.
    mockRepairCandidate.mockResolvedValue(false);

    await fireEvent.press(screen.getByText(RESTORE));
    await pressAlertButton('Restore');
    await settle();

    expect(mockRepairCandidate).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(RESTORE)).toBeNull();
  });

  it('a failed restore says so, and reloads the wallet it may have changed', async () => {
    mockRepairCandidate.mockResolvedValue(true);
    mockRestoreSigner.mockRejectedValue(new Error('Nothing was changed.'));
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    mockRefresh.mockClear();
    await fireEvent.press(screen.getByText(RESTORE));
    await pressAlertButton('Restore');
    await settle();
    expect(Alert.alert).toHaveBeenLastCalledWith(
      'Restore Failed',
      'Nothing was changed.'
    );
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });
});

describe('RekeyAccountScreen — signer-mode post-quantum hint', () => {
  beforeEach(() => {
    mockSignerMode = true;
    mockRekeyInfo = { isRekeyed: true, authAddress: 'MISSING_PQ_ADDR' };
  });

  it('points to Wallet Mode when a usable source is rekeyed to an unheld address', async () => {
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.getByTestId('signer-mode-pq-hint').props.children).toBe(
      "If this is the account's own post-quantum key and it's missing, Wallet Mode can restore it."
    );
    expect(mockStartSelfTest).not.toHaveBeenCalled();
    expect(mockRepairCandidate).not.toHaveBeenCalled();
  });

  it('does not render in wallet mode', async () => {
    mockSignerMode = false;
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryByTestId('signer-mode-pq-hint')).toBeNull();
  });

  it('renders when a post-quantum record sits at the auth address, whose key signer mode does not probe', async () => {
    mockWalletState.wallet.accounts.push({
      id: 'pq',
      address: 'MISSING_PQ_ADDR',
      type: AccountType.FALCON,
    });
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.getByTestId('signer-mode-pq-hint')).toBeTruthy();
    expect(mockStartSelfTest).not.toHaveBeenCalled();
    expect(mockRepairCandidate).not.toHaveBeenCalled();
  });

  it('renders for a post-quantum record derived from this account', async () => {
    mockWalletState.wallet.accounts.push({
      id: 'pq',
      address: 'MISSING_PQ_ADDR',
      type: AccountType.FALCON,
      derivedFrom: { accountId: 'src', address: 'SOURCE_ADDR' },
    });
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.getByTestId('signer-mode-pq-hint')).toBeTruthy();
  });

  it('does not render for a post-quantum record derived from another account', async () => {
    mockWalletState.wallet.accounts.push({
      id: 'pq',
      address: 'MISSING_PQ_ADDR',
      type: AccountType.FALCON,
      derivedFrom: { accountId: 'other', address: 'OTHER_ADDR' },
    });
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryByTestId('signer-mode-pq-hint')).toBeNull();
  });

  it('renders when a watch account sits at the auth address', async () => {
    mockWalletState.wallet.accounts.push({
      id: 'w',
      address: 'MISSING_PQ_ADDR',
      type: AccountType.WATCH,
    });
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.getByTestId('signer-mode-pq-hint')).toBeTruthy();
  });

  it("does not render when the auth address is one of this wallet's own-key accounts", async () => {
    mockRekeyInfo = { isRekeyed: true, authAddress: 'TARGET_ADDR' };
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryByTestId('signer-mode-pq-hint')).toBeNull();
  });

  it('does not render when the source is not rekeyed', async () => {
    mockRekeyInfo = { isRekeyed: false };
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    expect(screen.queryByTestId('signer-mode-pq-hint')).toBeNull();
  });
});

describe('RekeyAccountScreen: proceed label ink', () => {
  it('uses the ink for the error fill once enabled, not while disabled', async () => {
    mockTheme = FILL_INK_THEME;
    const { textMuted, disabled, error, onError } = FILL_INK_THEME.colors;
    const screen = await render(<RekeyAccountScreen />);
    await settle();
    const drawn = () => {
      const label = screen.getByText('Rekey Account');
      return {
        fill: StyleSheet.flatten(label.parent!.props.style).backgroundColor,
        ink: StyleSheet.flatten(label.props.style).color,
      };
    };

    expect(screen.getByText('Rekey Account')).toBeDisabled();
    expect(drawn()).toEqual({ fill: disabled, ink: textMuted });

    await fireEvent.press(screen.getByText('Target Account'));
    await settle();

    expect(screen.getByText('Rekey Account')).toBeEnabled();
    expect(drawn()).toEqual({ fill: error, ink: onError });
  });
});

it('shows the entire formatted target and the wallet warning on glass', async () => {
  // The formatter stub returns all 58 characters to exercise wrapping.
  jest
    .spyOn(addressUtils, 'formatAddress')
    .mockImplementation((value) => value);
  const address = algosdk.encodeAddress(new Uint8Array(32).fill(7));
  mockWalletState.wallet.accounts = [
    mockSourceAccount,
    { ...mockTargetAccount, address },
  ];
  const view = await render(<RekeyAccountScreen />);
  await settle();
  await fireEvent.press(view.getByText('Target Account'));
  await settle();
  const target = view.getByText(address);
  expect(target).toBeVisible();
  expect(target.props.numberOfLines).toBeUndefined();
  expect(view.getByText('Important Notes')).toBeVisible();
  const warning = view.getByText(
    '• This will transfer signing authority to the selected account\n• The account address will remain the same\n• You can reverse this operation later if needed\n• Both accounts must remain in your wallet for full functionality',
    { normalizer: (text) => text }
  );
  expect(warning).toBeVisible();
  expect(StyleSheet.flatten(warning.props.style)).toMatchObject({
    color: lightTheme.colors.warning,
    fontSize: lightTheme.typography.body.fontSize,
  });
  const box = StyleSheet.flatten(warning.parent!.props.style);
  expect(box.borderColor).toBe(lightTheme.colors.warning);
  expect(box.borderWidth).toBeGreaterThanOrEqual(2);
  expectNoticeSurface(
    warning.parent!,
    lightTheme.colors.warning,
    lightTheme.colors.warningLight
  );
});

it('paints Important Notes with the warning tint in dark mode', async () => {
  mockTheme = darkTheme;
  const view = await render(<RekeyAccountScreen />);
  await settle();
  expectNoticeSurface(
    view.getByText('Important Notes').parent!.parent!,
    darkTheme.colors.warning,
    darkTheme.colors.warningLight
  );
});

it.each([lightTheme, darkTheme])(
  'uses the surface and muted text for the disabled rekey action in $mode mode',
  async (theme) => {
    mockTheme = theme;
    const view = await render(<RekeyAccountScreen />);
    await settle();
    const label = view.getByText('Rekey Account');
    expect(label).toBeDisabled();
    expect(label.parent!.parent!).toHaveStyle({
      backgroundColor: theme.colors.surface,
      borderWidth: 1,
      borderColor: theme.colors.border,
    });
    expect(label).toHaveStyle({ color: theme.colors.textMuted });
  }
);
