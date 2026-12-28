/**
 * TASK-239 — money-math regression tests for SendScreen's native
 * spendable/Max calculation.
 *
 * The bug: the native balance state was declared but never populated, so
 * `getSpendableBase()` read `minBalance ?? 0` and the Algorand minimum-balance
 * reserve was silently dropped. The Max button (and the as-you-type validator)
 * therefore proposed an amount the on-chain send would reject.
 *
 * The fix reads the native funds from `NetworkService.getAccountFunds`, keyed
 * to the EFFECTIVE transaction network (`selectedAsset?.networkId ??
 * selectedNetworkId`), stored WITH its (address, networkId) identity, and
 * validated during render — an unloaded/mismatched record makes native
 * spendable 0n rather than reintroducing `minBalance = 0`.
 *
 * These tests assert the four behaviours the task calls out:
 *   1. native Max/spendable = balance - fee - minBalance, and an amount equal to
 *      `balance - fee` is now rejected;
 *   2. dual-network: Max uses the SELECTED network's minBalance, never the
 *      cross-network aggregate;
 *   3. asset-switch across networks recomputes against the new network's MBR
 *      (and takes the balance term from the validated record, not the older
 *      assetOptions snapshot);
 *   4. no stale MBR during load: immediately after an identity change, before
 *      the fetch resolves, native spendable is 0n and Max is unavailable.
 *
 * The balance figures come entirely from a mocked NetworkService — nothing real.
 */

import {
  expectPinnedAction,
  formScroll,
} from '@/__tests__/fixtures/mockKeyboardAwareScrollView';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import React from 'react';
import { Alert } from 'react-native';
import { TransactionService } from '@/services/transactions';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { render, fireEvent, act, within } from '@testing-library/react-native';
import type { AccountFunds } from '@/services/network';
import { addressSpellings } from '@/utils/__tests__/addressSpellings';
import { resolveAddressOrName } from '@/utils/address';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

// ---------------------------------------------------------------------------
// Mutable per-test state (all `mock`-prefixed so jest.mock factories may close
// over them; factory functions read them lazily at call time).
// ---------------------------------------------------------------------------
let mockActiveAccount: { id: string; address: string; type?: string } | null;
let mockCurrentNetwork: string;
let mockRouteParams: Record<string, unknown> | undefined;
let mockBalances: Record<string, AccountFunds>;
// What getSingleAssetBalance finds, by `${networkId}:${assetId}`.
let mockSingleAssets: Record<string, unknown>;
// When set, getSingleAssetBalance waits for it before answering.
let mockSingleAssetGate: Promise<void> | null;
// The native amount algod reports for the active account, by network: what
// the native send option carries.
let mockAlgodAmounts: Record<string, bigint>;

const mockGetAccountFunds = jest.fn();
// The whole portfolio, which Send must not wait for.
const mockGetAccountBalance = jest.fn();
const mockEstimateTransactionCost = jest.fn();
// Shared spy so a test can assert which NETWORK the ARC-0090 prefill resolved
// the asset's decimals against (getInstance(networkId).getAssetInfo(assetId)).
const mockGetAssetInfo = jest.fn();
const mockNavigate = jest.fn();
// The latest onPress each GlassButton rendered with, by label, so a test can
// run a handler the way a press would even while the button is disabled.
const mockButtonPress = new Map<string, () => unknown>();

const mockNetworkConfigs: Record<
  string,
  { nativeToken: string; capabilities: { envoi: boolean } }
> = {
  [VOI]: { nativeToken: 'VOI', capabilities: { envoi: true } },
  [ALGO]: { nativeToken: 'ALGO', capabilities: { envoi: false } },
};

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------
const mockSubmit = jest.fn();
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      submitTransaction: mockSubmit,
      getAccountBalance: (address: string) =>
        mockGetAccountBalance(networkId, address),
      getAccountFunds: (address: string) =>
        mockGetAccountFunds(networkId, address),
      getAssetInfo: (assetId: number) => mockGetAssetInfo(networkId, assetId),
      getSingleAssetBalance: async (_address: string, assetId: number) => {
        if (mockSingleAssetGate) await mockSingleAssetGate;
        return mockSingleAssets[`${networkId}:${assetId}`] ?? null;
      },
      getAlgodClient: () => ({
        accountInformation: () => ({
          do: async () => ({
            amount: mockAlgodAmounts[networkId] ?? 0,
            assets: [],
          }),
        }),
        getAssetByID: () => ({ do: async () => ({ params: {} }) }),
      }),
    }),
  },
}));

jest.mock('@/services/network/config', () => ({
  networkWithCapability: (capability: string) =>
    capability === 'messaging' ? VOI : undefined,
  getNetworkConfig: (networkId: string) =>
    mockNetworkConfigs[networkId] ?? mockNetworkConfigs[VOI],
  networkCapability: () => undefined,
  // A route network that isn't active gets the switch prompt.
  isNetworkAvailable: () => true,
}));

jest.mock('@/services/transactions', () => ({
  TransactionService: {
    estimateTransactionCost: (...args: unknown[]) =>
      mockEstimateTransactionCost(...args),
    signTransaction: jest.fn(),
    validateTransaction: jest.fn(async () => []),
  },
}));

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    signTransaction: jest.fn(),
    getSigningInfo: jest.fn(async () => null),
    getLedgerSigningInfo: jest.fn(async () => null),
    resolveSigningRoute: jest.fn(async () => ({
      kind: 'unavailable',
      reason: 'Cannot sign transactions for watch-only accounts',
    })),
  },
}));

jest.mock('@/services/names', () => ({
  getNameProvider: () => ({ searchNames: jest.fn(async () => []) }),
}));

jest.mock('@/utils/address', () => ({
  resolveAddressOrName: jest.fn(async () => ''),
  isLikelyEnvoiName: () => false,
  formatAddress: (a: string) => a,
}));

// The wallet store's balance for the active account on the active network,
// which Send's options come from: the native amount algod reports and the
// assets held on that network. One object per fixture state, like the store's
// cached selector.
let mockStoreView: { key: unknown[]; value: unknown } | null = null;
function mockActiveAccountBalance() {
  const network = mockCurrentNetwork;
  const key = [network, mockAlgodAmounts, mockSingleAssets];
  if (!mockStoreView || mockStoreView.key.some((v, i) => v !== key[i])) {
    const assets = Object.entries(mockSingleAssets)
      .filter(([id]) => id.startsWith(`${network}:`))
      .map(([, asset]) => asset);
    mockStoreView = {
      key,
      value: {
        balance: {
          address: 'ADDR',
          amount: mockAlgodAmounts[network] ?? 0n,
          minBalance: 0n,
          assets,
        },
        isLoading: false,
        isBackgroundRefreshing: false,
        error: null,
        reload: async () => {},
      },
    };
  }
  return mockStoreView.value;
}
const mockLoadAccountBalance = jest.fn(async (..._args: unknown[]) => {});
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
  useActiveAccountBalance: () => mockActiveAccountBalance(),
  // Send refreshes the active account's balance when it opens.
  useWalletStore: (
    selector: (state: { loadAccountBalance: () => Promise<void> }) => unknown
  ) => selector({ loadAccountBalance: mockLoadAccountBalance }),
}));

jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockCurrentNetwork,
  useCurrentNetworkConfig: () => mockNetworkConfigs[mockCurrentNetwork],
}));

let mockIsFocused = true;
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ key: 'send-route', params: mockRouteParams }),
  useNavigation: () => ({
    navigate: mockNavigate,
    getState: () => ({ key: 'home-stack' }),
    isFocused: () => mockIsFocused,
    goBack: jest.fn(),
    setParams: jest.fn(),
    dispatch: jest.fn(),
  }),
  CommonActions: { navigate: jest.fn() },
  // The screen is always focused here: run the focus callback as an effect,
  // re-running when the callback changes, as the real hook does while focused.
  useFocusEffect: (callback: () => void | (() => void)) => {
    const { useEffect } = require('react');
    useEffect(() => callback(), [callback]);
  },
}));

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('expo-image', () => ({ Image: () => null }));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

// Passthrough layout wrappers.
const passthrough = (name: string) => {
  const mod: Record<string, unknown> = {};
  mod[name] = ({ children }: { children: React.ReactNode }) => children;
  return mod;
};
jest.mock('@/components/common/NFTBackground', () =>
  passthrough('NFTBackground')
);
jest.mock('@/components/common/KeyboardAwareScrollView', () =>
  require('@/__tests__/fixtures/mockKeyboardAwareScrollView')
);
jest.mock('@/components/common/BlurredContainer', () =>
  passthrough('BlurredContainer')
);
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/common/GlassButton', () => {
  const { Pressable, Text } = require('react-native');
  return {
    GlassButton: ({
      label,
      disabled,
      onPress,
    }: {
      label: string;
      disabled: boolean;
      onPress?: () => unknown;
    }) => {
      if (onPress) mockButtonPress.set(label, onPress);
      return (
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={onPress}
        >
          <Text>{label}</Text>
        </Pressable>
      );
    },
  };
});
jest.mock('@/components/account/AccountListModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AddAccountModal', () => ({
  __esModule: true,
  default: () => null,
}));
let mockMessagingEnabled = true;
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => mockMessagingEnabled,
}));
const mockRecipientPicker = jest.fn((_props: { showGroups?: boolean }) => null);
jest.mock('@/components/account/AccountRecipientModal', () => ({
  __esModule: true,
  default: (props: { showGroups?: boolean }) => mockRecipientPicker(props),
}));

// The real selector renders `options`; the mock exposes one press target per
// option so a test can switch the selected asset/network exactly as the UI
// does (onSelect(networkId, assetId), which sets selectedAsset WITHOUT touching
// selectedNetworkId).
jest.mock('@/components/send/NetworkAssetSelector', () => {
  const { View, Text, Pressable } = require('react-native');
  return {
    __esModule: true,
    default: ({
      options,
      selectedAssetId,
      selectedNetworkId,
      onSelect,
      disabled,
    }: {
      options: { networkId: string; assetId: number }[];
      selectedAssetId?: number;
      selectedNetworkId?: string;
      onSelect: (networkId: string, assetId: number) => void;
      disabled?: boolean;
    }) => (
      <View testID="asset-selector">
        {options.map((o) => (
          <Pressable
            key={`${o.networkId}-${o.assetId}`}
            testID={`asset-option-${o.networkId}-${o.assetId}`}
            accessibilityState={{
              selected:
                o.networkId === selectedNetworkId &&
                o.assetId === selectedAssetId,
            }}
            onPress={() => !disabled && onSelect(o.networkId, o.assetId)}
          >
            <Text>{`${o.networkId}:${o.assetId}`}</Text>
          </Pressable>
        ))}
      </View>
    ),
  };
});

import SendScreen from '../SendScreen';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const bal = (
  networkId: string,
  amount: bigint,
  minBalance: bigint
): AccountFunds => ({
  amount,
  minBalance,
  assetAmount: null,
});

const MAX_LABEL = 'Send maximum spendable amount';
const AMOUNT_PLACEHOLDER = '0.000000';
const BALANCE_UNREAD = "Couldn't check your balance";

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mockIsFocused = true;
  mockActiveAccount = { id: 'a1', address: 'ADDR_VOI' };
  mockCurrentNetwork = VOI;
  mockRouteParams = undefined;
  mockBalances = {};
  mockSingleAssets = {};
  mockSingleAssetGate = null;
  mockAlgodAmounts = {};
  jest
    .mocked(SecureKeyManager.getSigningInfo)
    .mockReset()
    .mockResolvedValue({
      canSign: false,
      signingAddress: 'WATCH',
      isRekeyed: true,
      scheme: 'ed25519' as const,
    });
  jest
    .mocked(SecureKeyManager.getLedgerSigningInfo)
    .mockReset()
    .mockRejectedValue(new Error('No Ledger signer'));
  jest
    .mocked(SecureKeyManager.resolveSigningRoute)
    .mockReset()
    .mockResolvedValue({
      kind: 'unavailable',
      reason: 'Cannot sign transactions for watch-only accounts',
    });

  mockGetAccountBalance.mockReset();
  mockGetAccountFunds.mockReset();
  mockGetAccountFunds.mockImplementation((networkId: string) =>
    Promise.resolve(
      mockBalances[networkId] ?? {
        amount: 0n,
        minBalance: 0n,
        assetAmount: null,
      }
    )
  );

  mockEstimateTransactionCost.mockReset();
  mockEstimateTransactionCost.mockResolvedValue({ fee: 1000 });

  mockGetAssetInfo.mockReset();
  mockGetAssetInfo.mockResolvedValue(null);
  mockNavigate.mockReset();
  mockButtonPress.clear();
});

// Flush pending promises/effects (balance fetch, asset options, mappings).
const settle = () => act(async () => {});

it('offers Groups only on the messaging network', async () => {
  const view = await render(<SendScreen />);
  await settle();
  expect(mockRecipientPicker).toHaveBeenLastCalledWith(
    expect.objectContaining({ showGroups: true })
  );
  mockCurrentNetwork = ALGO;
  await view.rerender(<SendScreen />);
  await settle();
  expect(mockRecipientPicker).toHaveBeenLastCalledWith(
    expect.objectContaining({ showGroups: false })
  );
});

it('offers no Groups while messaging is turned off', async () => {
  mockMessagingEnabled = false;
  try {
    await render(<SendScreen />);
    await settle();
    expect(mockRecipientPicker).toHaveBeenLastCalledWith(
      expect.objectContaining({ showGroups: false })
    );
  } finally {
    mockMessagingEnabled = true;
  }
});

describe('Max before the first fee estimate', () => {
  async function pressMax() {
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    const estimate = makeDeferred<{ fee: number }>();
    mockEstimateTransactionCost.mockReturnValue(estimate.promise);
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.press(screen.getByLabelText(MAX_LABEL));
    const amount = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);
    const finishEstimate = async () => {
      await act(async () => estimate.resolve({ fee: 1000 }));
      await settle();
      expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();
    };
    return { screen, amount, finishEstimate };
  }

  it('leaves room for the fee and reserve on the first native Max tap', async () => {
    const { screen, amount, finishEstimate } = await pressMax();
    expect(amount.props.value).toBe('4.1');
    await finishEstimate();
    expect(amount.props.value).toBe('4.099');
    expect(screen.queryByText(/exceeds spendable balance/i)).toBeNull();
  });

  it('keeps an amount edited after Max while the estimate is pending', async () => {
    const { amount, finishEstimate } = await pressMax();
    expect(amount.props.value).toBe('4.1');
    await fireEvent.changeText(amount, '2');
    await finishEstimate();
    expect(amount.props.value).toBe('2');
  });

  it('uses the fee of the account that is sending after a switch', async () => {
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    const first = makeDeferred<{ fee: number }>();
    const second = makeDeferred<{ fee: number }>();
    mockEstimateTransactionCost.mockImplementation(
      ({ from }: { from: string }) =>
        from === 'ADDR_OTHER' ? second.promise : first.promise
    );
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.press(screen.getByLabelText(MAX_LABEL));
    mockActiveAccount = { id: 'a2', address: 'ADDR_OTHER' };
    await screen.rerender(<SendScreen />);
    await settle();
    await fireEvent.press(screen.getByLabelText(MAX_LABEL));
    const amount = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);

    await act(async () => first.resolve({ fee: 3000 }));
    await settle();
    expect(amount.props.value).toBe('4.1');
    await act(async () => second.resolve({ fee: 1000 }));
    await settle();
    expect(amount.props.value).toBe('4.099');
  });

  it('keeps the full token balance when the fee arrives', async () => {
    mockSingleAssets = {
      [`${VOI}:12345`]: {
        assetId: 12345,
        amount: 7_000_000n,
        decimals: 6,
        symbol: 'TST',
        name: 'Test',
        assetType: 'asa',
      },
    };
    mockRouteParams = { networkId: VOI, asset: '12345' };
    const { amount, finishEstimate } = await pressMax();
    expect(amount.props.value).toBe('7');
    await finishEstimate();
    expect(amount.props.value).toBe('7');
  });
});

describe('SendScreen native minimum-balance math (TASK-239)', () => {
  it('subtracts the selected network minBalance from native Max', async () => {
    // 5 VOI balance, 0.9 VOI reserve, 0.001 VOI fee (from the route param).
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockRouteParams = { fee: '1000' };

    const screen = await render(<SendScreen />);
    await settle();

    const maxButton = await screen.findByLabelText(MAX_LABEL);
    await fireEvent.press(maxButton);

    // balance - fee - minBalance = 5_000_000 - 1000 - 900_000 = 4_099_000.
    // Before the fix (minBalance dropped) this would have filled "4.999".
    const amountInput = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);
    expect(amountInput.props.value).toBe('4.099');
    expect(amountInput.props.value).not.toBe('4.999');
    await settle();
  });

  it('offers Max from the native funds without reading the whole portfolio', async () => {
    mockGetAccountBalance.mockReturnValue(new Promise(() => {}));
    mockGetAccountFunds.mockResolvedValue({
      amount: 5_000_000n,
      minBalance: 900_000n,
      assetAmount: null,
    });
    mockRouteParams = { fee: '1000' };

    const screen = await render(<SendScreen />);
    await settle();

    await fireEvent.press(screen.getByLabelText(MAX_LABEL));
    expect(screen.getByPlaceholderText(AMOUNT_PLACEHOLDER).props.value).toBe(
      '4.099'
    );
    expect(mockGetAccountBalance).not.toHaveBeenCalled();
    await settle();
  });

  it('rejects a native amount equal to balance - fee (reserve ignored)', async () => {
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockRouteParams = { fee: '1000' };

    const screen = await render(<SendScreen />);
    await settle();
    await screen.findByLabelText(MAX_LABEL);

    const amountInput = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);

    // "4.999" == balance - fee. Spendable is 4.099, so this must error now.
    // (Pre-fix, spendable == balance - fee, so this was wrongly accepted.)
    await fireEvent.changeText(amountInput, '4.999');
    expect(screen.queryByText(/exceeds spendable balance/i)).toBeTruthy();

    // The actual spendable amount is accepted.
    await fireEvent.changeText(amountInput, '4.099');
    expect(screen.queryByText(/exceeds spendable balance/i)).toBeNull();
    await settle();
  });

  it('uses only the SELECTED network MBR, never the cross-network aggregate', async () => {
    // Both networks hold a reserve. A regression that subtracted a
    // cross-network SUM of the reserves (0.9 + 0.5 = 1.4) would compute a
    // smaller Max.
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockBalances[ALGO] = bal(ALGO, 3_000_000n, 500_000n);

    const screen = await render(<SendScreen />);
    await settle();

    const maxButton = await screen.findByLabelText(MAX_LABEL);
    await fireEvent.press(maxButton);

    const amountInput = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);
    // Correct (VOI-only): 5_000_000 - 1000 - 900_000 = 4_099_000 -> "4.099".
    // Aggregate bug would give 5_000_000 - 1000 - 1_400_000 -> "3.599".
    expect(amountInput.props.value).toBe('4.099');
    expect(amountInput.props.value).not.toBe('3.599');

    // The spend network's balance is fetched; the other network's is not summed.
    const fetchedNetworks = mockGetAccountFunds.mock.calls.map((c) => c[0]);
    expect(fetchedNetworks).toContain(VOI);
    expect(fetchedNetworks).not.toContain(ALGO);
    await settle();
  });

  it("computes Max against network B's reserve when B is the active network", async () => {
    // Send is on the active network: with ALGO active, only ALGO's native
    // option is offered and its reserve applies.
    mockCurrentNetwork = ALGO;
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockBalances[ALGO] = bal(ALGO, 3_000_000n, 500_000n);
    mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };

    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.queryByTestId(`asset-option-${VOI}-0`)).toBeNull();

    // 3_000_000 - 1000 - 500_000 -> "2.499", using ALGO's reserve (0.5),
    // NOT VOI's (0.9).
    const maxButton = await screen.findByLabelText(MAX_LABEL);
    await fireEvent.press(maxButton);
    const amountInput = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);
    expect(amountInput.props.value).toBe('2.499');
    await settle();
  });

  it('takes the native balance term from the validated record, not the assetOptions snapshot', async () => {
    // The option's snapshot carries a STALE VOI amount (9.0); the fresh
    // NetworkService record says 5.0. Round-4 of the design requires BOTH the
    // balance and the reserve to come from the validated record.
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockAlgodAmounts = { [VOI]: 9_000_000n, [ALGO]: 3_000_000n };

    const screen = await render(<SendScreen />);
    await settle();

    const maxButton = await screen.findByLabelText(MAX_LABEL);
    await fireEvent.press(maxButton);

    const amountInput = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);
    // Record-based: 5_000_000 - 1000 - 900_000 = 4_099_000 -> "4.099".
    // Snapshot-based: 9_000_000 - 1000 - 900_000 -> "8.099".
    expect(amountInput.props.value).toBe('4.099');
    expect(amountInput.props.value).not.toBe('8.099');
    await settle();
  });

  it('treats native spendable as 0n (Max unavailable) while the balance on a newly active network is loading', async () => {
    mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };

    // Control resolution per network so we can inspect the render BETWEEN an
    // identity change and the fetch resolving.
    const voiD = makeDeferred<AccountFunds>();
    const algoD = makeDeferred<AccountFunds>();
    mockGetAccountFunds.mockImplementation((networkId: string) =>
      networkId === VOI ? voiD.promise : algoD.promise
    );

    const screen = await render(<SendScreen />);
    await settle();

    // Resolve VOI: Max becomes available for the VOI reserve.
    await act(async () => {
      voiD.resolve(bal(VOI, 5_000_000n, 900_000n));
    });
    expect(screen.getByLabelText(MAX_LABEL)).toBeTruthy();

    // The network switches to ALGO, whose fetch stays pending.
    mockCurrentNetwork = ALGO;
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });

    // The identity now mismatches the (VOI) record: native spendable is 0n, so
    // Max is gone — NOT a figure derived from VOI's reserve.
    expect(screen.queryByLabelText(MAX_LABEL)).toBeNull();

    // The amount is not judged against a balance that is not known yet.
    const amountInput = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);
    await fireEvent.changeText(amountInput, '0.1');
    expect(screen.queryByText(/exceeds spendable balance/i)).toBeNull();
    expect(screen.queryByText(BALANCE_UNREAD)).toBeNull();

    // Once ALGO resolves, Max returns and the amount is within spendable again.
    await act(async () => {
      algoD.resolve(bal(ALGO, 3_000_000n, 500_000n));
    });
    expect(screen.getByLabelText(MAX_LABEL)).toBeTruthy();
    expect(screen.queryByText(/exceeds spendable balance/i)).toBeNull();
    await settle();
  });
});

describe('SendScreen ARC-0090 prefill network resolution (TASK-245 item 1)', () => {
  it('resolves the prefill decimals against the deep-link networkId, not the network the screen was on before', async () => {
    // Asset 12345 carries DIFFERENT decimals per network: 6 on VOI, 2 on ALGO.
    // The prefill converts the URI's RAW base-unit amount to a display amount
    // using those decimals, so the network it looks them up on decides the
    // magnitude the user sees.
    mockGetAssetInfo.mockImplementation((networkId: string) =>
      Promise.resolve({ params: { decimals: networkId === VOI ? 6 : 2 } })
    );

    // The screen is ALREADY MOUNTED sitting on ALGORAND (no route network yet).
    mockCurrentNetwork = ALGO;
    mockRouteParams = undefined;
    const screen = await render(<SendScreen />);
    await settle();

    // The network switches to VOI and a deep link arrives on the mounted
    // screen, naming VOI + asset 12345 + a raw base-unit amount of 1_000_000.
    // The bug resolved decimals against the STALE ALGORAND network.
    mockCurrentNetwork = VOI;
    mockRouteParams = { networkId: VOI, asset: '12345', amount: '1000000' };
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();

    // The decimals lookup MUST have gone to VOI (the link's network), never to
    // the stale ALGORAND network the screen was previously on.
    const assetInfoNetworks = mockGetAssetInfo.mock.calls.map((c) => c[0]);
    expect(assetInfoNetworks).toContain(VOI);
    expect(assetInfoNetworks).not.toContain(ALGO);
    // And it looked up the asset the link named.
    expect(mockGetAssetInfo).toHaveBeenCalledWith(VOI, 12345);

    // Magnitude proof: 1_000_000 raw / 10^6 (VOI decimals) = "1". The stale
    // network (ALGO, 2 decimals) would have prefilled "10000" — a 100x error.
    expect(screen.getByDisplayValue('1')).toBeTruthy();
    expect(screen.queryByDisplayValue('10000')).toBeNull();
    await settle();
  });

  it('resolves against the route network once it is active, never the network active before', async () => {
    // Cold-start equivalent: mounted directly with the deep link. The global
    // network is ALGO, but the link names VOI: nothing is prefilled until the
    // switch, and then the prefill uses VOI.
    mockGetAssetInfo.mockImplementation((networkId: string) =>
      Promise.resolve({ params: { decimals: networkId === VOI ? 6 : 2 } })
    );
    mockCurrentNetwork = ALGO;
    mockRouteParams = { networkId: VOI, asset: '12345', amount: '1000000' };

    const screen = await render(<SendScreen />);
    await settle();
    expect(mockGetAssetInfo).not.toHaveBeenCalled();
    expect(screen.queryByPlaceholderText(AMOUNT_PLACEHOLDER)).toBeNull();

    mockCurrentNetwork = VOI;
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();

    expect(mockGetAssetInfo).toHaveBeenCalledWith(VOI, 12345);
    const assetInfoNetworks = mockGetAssetInfo.mock.calls.map((c) => c[0]);
    expect(assetInfoNetworks).not.toContain(ALGO);
    expect(screen.getByDisplayValue('1')).toBeTruthy();
    await settle();
  });
});

describe('a payment request naming an asset on the active network', () => {
  const sourceBalances = [
    {
      networkId: VOI,
      balance: {
        assetId: 302190,
        amount: 5_000_000n,
        decimals: 6,
        symbol: 'aUSDC',
        name: 'Voi aUSDC',
      },
    },
    {
      networkId: ALGO,
      balance: {
        assetId: 31566704,
        amount: 3_000_000n,
        decimals: 6,
        symbol: 'USDC',
        name: 'Algorand USDC',
      },
    },
  ];

  beforeEach(() => {
    // The request's asset (31566704) is on Algorand, the active network.
    mockCurrentNetwork = ALGO;
    // Both versions are held, each on its own network.
    mockSingleAssets = {
      [`${VOI}:302190`]: { ...sourceBalances[0].balance, assetType: 'asa' },
      [`${ALGO}:31566704`]: { ...sourceBalances[1].balance, assetType: 'asa' },
    };
    mockGetAssetInfo.mockImplementation(async (networkId: string) => ({
      params: { decimals: networkId === ALGO ? 6 : 2 },
    }));
  });

  it('selects and estimates the exact requested asset on its network', async () => {
    mockRouteParams = { asset: '31566704' };
    const screen = await render(<SendScreen />);
    await settle();

    expect(
      screen.getByTestId(`asset-option-${ALGO}-31566704`).props
        .accessibilityState.selected
    ).toBe(true);
    await fireEvent.changeText(
      screen.getByPlaceholderText(AMOUNT_PLACEHOLDER),
      '1'
    );
    await settle();
    expect(mockEstimateTransactionCost).toHaveBeenLastCalledWith(
      expect.objectContaining({ networkId: ALGO, assetId: 31566704 })
    );
  });

  it('prefills the amount using decimals from the requested asset network', async () => {
    mockRouteParams = { asset: '31566704', amount: '1500000' };
    const screen = await render(<SendScreen />);
    await settle();

    expect(mockGetAssetInfo).toHaveBeenCalledWith(ALGO, 31566704);
    expect(mockGetAssetInfo.mock.calls.map((call) => call[0])).not.toContain(
      VOI
    );
    expect(screen.getByPlaceholderText(AMOUNT_PLACEHOLDER).props.value).toBe(
      '1.5'
    );
  });

  it('keeps the route network when it is explicitly named', async () => {
    mockCurrentNetwork = VOI;
    mockRouteParams = {
      networkId: VOI,
      asset: '31566704',
      amount: '1500000',
    };
    const screen = await render(<SendScreen />);
    await settle();

    expect(mockGetAssetInfo).toHaveBeenCalledWith(VOI, 31566704);
    expect(mockGetAssetInfo.mock.calls.map((call) => call[0])).not.toContain(
      ALGO
    );
    expect(screen.getByPlaceholderText(/^0\./).props.value).toBe('15000');
  });

  it("offers no other network's version when the requested asset is not held", async () => {
    mockSingleAssets = {
      [`${VOI}:302190`]: { ...sourceBalances[0].balance, assetType: 'asa' },
    };
    mockRouteParams = { asset: '31566704' };
    const screen = await render(<SendScreen />);
    await settle();

    expect(screen.queryByTestId(`asset-option-${VOI}-302190`)).toBeNull();
    expect(screen.queryByTestId(`asset-option-${ALGO}-31566704`)).toBeNull();
  });
});

describe('SendScreen: a new payment request replaces the previous one', () => {
  const RECIPIENT_A = require('algosdk').generateAccount().addr.toString();
  const RECIPIENT_B = require('algosdk').generateAccount().addr.toString();
  const NOTE_PLACEHOLDER = 'Add a note...';
  const RECIPIENT_PLACEHOLDER = 'Enter address';
  const LINK_1 = {
    recipient: RECIPIENT_A,
    amount: '100000000',
    note: 'invoice 7',
    isXnote: true,
    label: 'Shop',
    fee: '5000',
  };

  /** Deliver a new set of route params to the already-mounted screen. */
  const deliver = async (
    screen: Awaited<ReturnType<typeof render>>,
    params: Record<string, unknown> | undefined
  ) => {
    mockRouteParams = params;
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();
  };

  it('clears the previous amount, note, label and fee when the new link carries none', async () => {
    // Keep the link's own fee on screen: an estimate that never settles cannot
    // replace it.
    mockEstimateTransactionCost.mockImplementation(() => new Promise(() => {}));
    mockRouteParams = LINK_1;
    const screen = await render(<SendScreen />);
    await settle();

    // Link 1 prefilled everything it carries.
    expect(screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER).props.value).toBe(
      RECIPIENT_A
    );
    expect(screen.getByDisplayValue('100')).toBeTruthy();
    expect(screen.getByDisplayValue('invoice 7')).toBeTruthy();
    expect(screen.getByPlaceholderText(NOTE_PLACEHOLDER).props.editable).toBe(
      false
    );
    expect(screen.getByText(/Estimated Fee: 0\.005/)).toBeTruthy();

    await deliver(screen, { recipient: RECIPIENT_B });

    expect(screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER).props.value).toBe(
      RECIPIENT_B
    );
    expect(screen.queryByDisplayValue('100')).toBeNull();
    expect(screen.queryByDisplayValue('invoice 7')).toBeNull();
    expect(screen.getByPlaceholderText(NOTE_PLACEHOLDER).props.editable).toBe(
      true
    );
    expect(screen.queryByText(/Fixed/)).toBeNull();
    expect(screen.queryByText(/Shop/)).toBeNull();
    expect(screen.queryByText(/Estimated Fee/)).toBeNull();
  });

  it("applies the new link's amount and clears the previous note", async () => {
    mockRouteParams = LINK_1;
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByDisplayValue('invoice 7')).toBeTruthy();

    await deliver(screen, { recipient: RECIPIENT_B, amount: '2000000' });

    expect(screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER).props.value).toBe(
      RECIPIENT_B
    );
    expect(screen.getByPlaceholderText(AMOUNT_PLACEHOLDER).props.value).toBe(
      '2'
    );
    const noteInput = screen.getByPlaceholderText(NOTE_PLACEHOLDER);
    expect(noteInput.props.value).toBe('');
    expect(noteInput.props.editable).toBe(true);
  });

  it('re-estimates the fee when the new link carries the same amount', async () => {
    // The estimate resolves to 0.001 (beforeEach). Both links ask for 2, so the
    // amount field does not change between them; the fee must still be shown
    // for the new request rather than left at the reset value.
    mockRouteParams = { recipient: RECIPIENT_A, amount: '2000000' };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();

    await deliver(screen, { recipient: RECIPIENT_B, amount: '2000000' });

    expect(screen.getByPlaceholderText(AMOUNT_PLACEHOLDER).props.value).toBe(
      '2'
    );
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();
  });

  it("sends only to the new link's recipient, never the previous one", async () => {
    mockActiveAccount = { id: 'a1', address: 'ADDR_VOI', type: 'standard' };
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };
    jest
      .mocked(require('@/utils/address').resolveAddressOrName)
      .mockImplementation(async (input: string) => input);

    mockRouteParams = { recipient: RECIPIENT_A, amount: '100000' };
    const screen = await render(<SendScreen />);
    await settle();

    const pressSend = async () => {
      const send = mockButtonPress.get('Send Transaction');
      expect(send).toBeDefined();
      await act(async () => {
        await send!();
      });
    };
    const confirmedRecipients = () =>
      mockNavigate.mock.calls
        .filter((c) => c[0] === 'TransactionConfirmation')
        .map((c) => (c[1] as { recipient: string }).recipient);

    await pressSend();
    expect(confirmedRecipients()).toEqual([RECIPIENT_A]);

    // Link 2 arrives: Send goes to its recipient at once.
    await deliver(screen, { recipient: RECIPIENT_B, amount: '100000' });
    await pressSend();
    expect(confirmedRecipients()).toEqual([RECIPIENT_A, RECIPIENT_B]);
  });

  it("sends to the new link's recipient when the lookup of a typed name finishes late", async () => {
    mockActiveAccount = { id: 'a1', address: 'ADDR_VOI', type: 'standard' };
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };
    // The typed name resolves only when the test says so.
    const lateA = makeDeferred<string>();
    jest
      .mocked(require('@/utils/address').resolveAddressOrName)
      .mockImplementation(() => lateA.promise);

    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.changeText(
      screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER),
      'alice.voi'
    );
    // The debounce fires and the lookup starts, still pending.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await settle();

    await deliver(screen, { recipient: RECIPIENT_B, amount: '100000' });
    // The lookup finishes after the link arrived.
    await act(async () => {
      lateA.resolve(RECIPIENT_A);
    });
    await settle();

    const pressSend = async () => {
      const send = mockButtonPress.get('Send Transaction');
      expect(send).toBeDefined();
      await act(async () => {
        await send!();
      });
    };
    const confirmedRecipients = () =>
      mockNavigate.mock.calls
        .filter((c) => c[0] === 'TransactionConfirmation')
        .map((c) => (c[1] as { recipient: string }).recipient);

    await pressSend();
    expect(confirmedRecipients()).toEqual([RECIPIENT_B]);
  });

  describe('while the previous send is validated', () => {
    /** Presses Send for link A; validation ends when `finish` is called. */
    const pressSendForA = async (outcome: () => string[]) => {
      jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      jest.spyOn(console, 'error').mockImplementation(() => {});
      mockActiveAccount = { id: 'a1', address: 'ADDR_VOI', type: 'standard' };
      mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
      mockAlgodAmounts = { [VOI]: 5_000_000n };
      mockRouteParams = { recipient: RECIPIENT_A, amount: '100000' };
      const screen = await render(<SendScreen />);
      await settle();
      const validation = makeDeferred<void>();
      jest
        .mocked(TransactionService.validateTransaction)
        .mockImplementationOnce(() => validation.promise.then(outcome));
      await act(async () => {
        void fireEvent.press(screen.getByText('Send Transaction'));
      });
      expect(screen.getByText('Sending...')).toBeTruthy();
      return { screen, finish: () => act(async () => validation.resolve()) };
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each<[string, () => string[]]>([
      ['passes', () => []],
      ['finds an error', () => ['Insufficient balance']],
      [
        'fails',
        () => {
          throw new Error('offline');
        },
      ],
    ])(
      'leaves the form to the new link when that validation %s',
      async (_result, outcome) => {
        const { screen, finish } = await pressSendForA(outcome);
        await deliver(screen, { recipient: RECIPIENT_B, amount: '200000' });
        await finish();
        expect(mockNavigate).not.toHaveBeenCalled();
        expect(Alert.alert).not.toHaveBeenCalled();

        await fireEvent.press(
          screen.getByRole('button', { name: 'Send Transaction' })
        );
        expect(mockNavigate.mock.calls).toEqual([
          [
            'TransactionConfirmation',
            expect.objectContaining({ recipient: RECIPIENT_B, amount: '0.2' }),
          ],
        ]);
      }
    );

    it('opens no review over the switch prompt of a link for another network', async () => {
      const { screen, finish } = await pressSendForA(() => []);
      await deliver(screen, {
        recipient: RECIPIENT_B,
        networkId: ALGO,
        paymentRequest: true,
      });
      expect(screen.getByText('Switch')).toBeTruthy();
      await finish();
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });

  it('keeps the recipient, without a lookup, when the new link names the same one', async () => {
    mockActiveAccount = { id: 'a1', address: 'ADDR_VOI', type: 'standard' };
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };
    const lookup = jest.mocked(require('@/utils/address').resolveAddressOrName);
    lookup.mockClear();
    mockRouteParams = { recipient: RECIPIENT_A, amount: '100000' };
    const screen = await render(<SendScreen />);
    await settle();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await settle();

    await deliver(screen, { recipient: RECIPIENT_A, amount: '200000' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await settle();

    expect(lookup).not.toHaveBeenCalled();
    const send = mockButtonPress.get('Send Transaction');
    expect(send).toBeDefined();
    await act(async () => {
      await send!();
    });
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ recipient: RECIPIENT_A, amount: '0.2' })
    );
  });

  it("drops the previous request's pending fee when the new one has no amount", async () => {
    // No estimate starts for link 2 (it has no amount), so only the reset can
    // discard link 1's estimate still in flight.
    const late = makeDeferred<{ fee: number }>();
    mockEstimateTransactionCost.mockImplementation(() => late.promise);
    mockRouteParams = { recipient: RECIPIENT_A, amount: '100000000' };
    const screen = await render(<SendScreen />);
    await settle();
    expect(mockEstimateTransactionCost).toHaveBeenCalled();

    await deliver(screen, { recipient: RECIPIENT_B });
    await act(async () => {
      late.resolve({ fee: 9000 });
    });
    await settle();

    expect(screen.queryByText(/Estimated Fee/)).toBeNull();
  });

  it("never shows a fee estimated for the previous request's inputs", async () => {
    // Any estimate priced on link 1's amount (100) finishes late, with 0.009;
    // estimates for link 2's amount (2) finish at once with 0.001.
    const late = makeDeferred<{ fee: number }>();
    mockEstimateTransactionCost.mockImplementation(
      (p: { amount?: bigint | number }) =>
        p.amount !== undefined && BigInt(p.amount) === 100000000n
          ? late.promise
          : Promise.resolve({ fee: 1000 })
    );
    mockRouteParams = { recipient: RECIPIENT_A, amount: '100000000' };
    const screen = await render(<SendScreen />);
    await settle();

    await deliver(screen, { recipient: RECIPIENT_B, amount: '2000000' });
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();

    await act(async () => {
      late.resolve({ fee: 9000 });
    });
    await settle();

    expect(screen.queryByText(/Estimated Fee: 0\.009/)).toBeNull();
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();
  });

  it('never shows a fee estimated before a network switch', async () => {
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockBalances[ALGO] = bal(ALGO, 3_000_000n, 500_000n);
    mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };
    // Estimates on VOI finish late, with 0.009; on ALGO at once, with 0.001.
    const late = makeDeferred<{ fee: number }>();
    mockEstimateTransactionCost.mockImplementation(
      (p: { networkId?: string }) =>
        p.networkId === VOI ? late.promise : Promise.resolve({ fee: 1000 })
    );

    const screen = await render(<SendScreen />);
    await settle();
    await screen.findByLabelText(MAX_LABEL);
    await fireEvent.changeText(
      screen.getByPlaceholderText(AMOUNT_PLACEHOLDER),
      '1'
    );
    await settle();
    expect(mockEstimateTransactionCost).toHaveBeenCalledWith(
      expect.objectContaining({ networkId: VOI })
    );

    // The network switches to ALGO while the VOI estimate is still pending.
    mockCurrentNetwork = ALGO;
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();
    await screen.findByLabelText(MAX_LABEL);
    await act(async () => {
      late.resolve({ fee: 9000 });
    });
    await settle();
    expect(screen.queryByText(/Estimated Fee: 0\.009/)).toBeNull();

    // An amount on the new network is priced on that network.
    await fireEvent.changeText(
      screen.getByPlaceholderText(AMOUNT_PLACEHOLDER),
      '0.5'
    );
    await settle();
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();
  });

  it('keeps the amount and note when qrResult-only params reach an open Send', async () => {
    mockRouteParams = {
      recipient: RECIPIENT_A,
      amount: '100000000',
      note: 'invoice 7',
    };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByDisplayValue('100')).toBeTruthy();

    // A bare scanned address delivered in place, as `qrResult` only.
    await deliver(screen, { qrResult: RECIPIENT_B });

    expect(screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER).props.value).toBe(
      RECIPIENT_B
    );
    expect(screen.getByDisplayValue('100')).toBeTruthy();
    expect(screen.getByDisplayValue('invoice 7')).toBeTruthy();

    // Send then clears the consumed qrResult from its params.
    await deliver(screen, { qrResult: undefined });

    expect(screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER).props.value).toBe(
      RECIPIENT_B
    );
    expect(screen.getByDisplayValue('100')).toBeTruthy();
    expect(screen.getByDisplayValue('invoice 7')).toBeTruthy();
  });

  it('keeps the edited amount and the scanned recipient when qrResult is merged into the open request', async () => {
    const request = {
      recipient: RECIPIENT_A,
      amount: '100000000',
      note: 'invoice 7',
    };
    mockRouteParams = request;
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByDisplayValue('100')).toBeTruthy();

    // The user edits the amount the request prefilled.
    await fireEvent.changeText(screen.getByDisplayValue('100'), '5');
    await settle();

    // The scanner merges a bare scanned address into the open request.
    await deliver(screen, { ...request, qrResult: RECIPIENT_B });

    expect(screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER).props.value).toBe(
      RECIPIENT_B
    );
    expect(screen.getByDisplayValue('5')).toBeTruthy();
    expect(screen.queryByDisplayValue('100')).toBeNull();

    // Send then clears the consumed qrResult; the request params are unchanged.
    await deliver(screen, { ...request, qrResult: undefined });

    expect(screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER).props.value).toBe(
      RECIPIENT_B
    );
    expect(screen.getByDisplayValue('5')).toBeTruthy();
    expect(screen.getByDisplayValue('invoice 7')).toBeTruthy();
  });

  it.each(['typed', 'maximum'])(
    'never replaces a %s amount with the requested one',
    async (how) => {
      const decimals = makeDeferred<{ params: { decimals: number } }>();
      mockGetAssetInfo.mockReturnValue(decimals.promise);
      mockSingleAssets = {
        [`${VOI}:12345`]: {
          assetId: 12345,
          amount: 7_000_000n,
          decimals: 6,
          symbol: 'TST',
          name: 'Test',
          assetType: 'asa',
        },
      } as unknown as typeof mockSingleAssets;
      mockRouteParams = { networkId: VOI, asset: '12345', amount: '1000000' };
      const screen = await render(<SendScreen />);
      await settle();
      const field = () => screen.getByPlaceholderText(/^0\./);
      if (how === 'typed') await fireEvent.changeText(field(), '5');
      else await fireEvent.press(screen.getByLabelText(MAX_LABEL));
      const entered = how === 'typed' ? '5' : '7';
      expect(field().props.value).toBe(entered);

      await act(async () => decimals.resolve({ params: { decimals: 6 } }));
      await settle();
      expect(field().props.value).toBe(entered);
    }
  );

  it("never writes the previous link's late amount into the new request", async () => {
    const decimals = makeDeferred<{ params: { decimals: number } }>();
    mockGetAssetInfo.mockReturnValue(decimals.promise);
    mockRouteParams = { networkId: VOI, asset: '12345', amount: '1000000' };
    const screen = await render(<SendScreen />);
    await settle();
    expect(mockGetAssetInfo).toHaveBeenCalledWith(VOI, 12345);

    await deliver(screen, { recipient: RECIPIENT_B });

    // Link 1's decimals lookup finishes only after link 2 arrived.
    await act(async () => {
      decimals.resolve({ params: { decimals: 6 } });
    });
    await settle();

    expect(screen.getByPlaceholderText(RECIPIENT_PLACEHOLDER).props.value).toBe(
      RECIPIENT_B
    );
    expect(screen.queryByDisplayValue('1')).toBeNull();
    expect(screen.getByPlaceholderText(/^0\./).props.value).toBe('');
  });
});

it('retries a failed WATCH authority lookup without showing watch-only status', async () => {
  mockActiveAccount = { id: 'watch', address: 'WATCH', type: 'watch' };
  const retry =
    makeDeferred<
      Awaited<ReturnType<typeof SecureKeyManager.resolveSigningRoute>>
    >();
  jest
    .mocked(SecureKeyManager.resolveSigningRoute)
    .mockRejectedValueOnce(new Error('offline'))
    .mockReturnValueOnce(retry.promise);
  const screen = await render(<SendScreen />);
  await settle();
  expect(screen.getByText("Couldn't check signing authority")).toBeTruthy();
  expect(screen.queryByText(/This is a watch-only account/)).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Send Transaction' })
  ).toBeDisabled();
  await fireEvent.press(screen.getByText('Retry'));
  await settle();
  expect(screen.queryByText(/This is a watch-only account/)).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Send Transaction' })
  ).toBeDisabled();
  await act(async () =>
    retry.resolve({
      kind: 'ledger',
      ledgerAccount: {} as never,
      signerAddress: 'LEDGER',
      viaRekey: true,
    })
  );
  expect(screen.queryByText("Couldn't check signing authority")).toBeNull();
  expect(screen.getByText(/Ledger signer detected/)).toBeTruthy();
  expect(SecureKeyManager.resolveSigningRoute).toHaveBeenCalledTimes(2);
  expect(SecureKeyManager.resolveSigningRoute).toHaveBeenLastCalledWith(
    'WATCH',
    VOI
  );
});

// TASK-425: the screen allows a WATCH send exactly when the signer's route
// would sign it.
describe('WATCH accounts follow the signing route (TASK-425)', () => {
  it('a WATCH rekeyed to a key we hold can send', async () => {
    mockActiveAccount = { id: 'watch', address: 'WATCH', type: 'watch' };
    jest.mocked(SecureKeyManager.resolveSigningRoute).mockResolvedValue({
      kind: 'software',
      signingAddress: 'AUTH',
      rekeyedTo: 'AUTH',
    });
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByText(/rekeyed to a key in this wallet/)).toBeTruthy();
    expect(screen.queryByText(/This is a watch-only account/)).toBeNull();
    expect(SecureKeyManager.resolveSigningRoute).toHaveBeenCalledWith(
      'WATCH',
      VOI
    );
  });

  it('a WATCH rekeyed to an airgap signer can send, by QR', async () => {
    mockActiveAccount = { id: 'watch', address: 'WATCH', type: 'watch' };
    jest.mocked(SecureKeyManager.resolveSigningRoute).mockResolvedValue({
      kind: 'remote-signer',
      signingAddress: 'AIRGAP',
      rekeyedTo: 'AIRGAP',
    });
    const screen = await render(<SendScreen />);
    await settle();
    expect(
      screen.getByText(
        '🔑 This account is rekeyed to an airgap signer. You can send transactions by scanning QR codes with it.'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/This is a watch-only account/)).toBeNull();
  });

  // Fills a valid recipient and a spendable amount, so the only remaining
  // reason the Send button could be disabled is the WATCH gate.
  const fillSendable = async (screen: Awaited<ReturnType<typeof render>>) => {
    const recipient = require('algosdk').generateAccount().addr.toString();
    jest
      .mocked(require('@/utils/address').resolveAddressOrName)
      .mockResolvedValue(recipient);
    await fireEvent.changeText(
      screen.getByPlaceholderText('Enter address'),
      recipient
    );
    // Recipient resolution is debounced by 500ms.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await settle();
    await fireEvent.changeText(
      screen.getByPlaceholderText(AMOUNT_PLACEHOLDER),
      '0.1'
    );
    await settle();
  };

  it.each([
    ['software', { kind: 'software', signingAddress: 'AUTH' }, false],
    [
      'ledger',
      {
        kind: 'ledger',
        ledgerAccount: {},
        signerAddress: 'LEDGER',
        viaRekey: true,
      },
      false,
    ],
    [
      'remote-signer',
      {
        kind: 'remote-signer',
        signingAddress: 'AIRGAP',
        rekeyedTo: 'AIRGAP',
      },
      false,
    ],
    ['unavailable', { kind: 'unavailable', reason: 'no' }, true],
  ])(
    'a %s route decides whether a filled WATCH send is allowed',
    async (_kind, route, disabled) => {
      mockActiveAccount = { id: 'watch', address: 'WATCH', type: 'watch' };
      mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
      mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };
      jest
        .mocked(SecureKeyManager.resolveSigningRoute)
        .mockResolvedValue(route as never);
      const screen = await render(<SendScreen />);
      await settle();
      await fillSendable(screen);
      const button = screen.getByRole('button', { name: 'Send Transaction' });
      if (disabled) expect(button).toBeDisabled();
      else expect(button).not.toBeDisabled();
    }
  );

  it('a WATCH with no route stays watch-only', async () => {
    mockActiveAccount = { id: 'watch', address: 'WATCH', type: 'watch' };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByText(/This is a watch-only account/)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Send Transaction' })
    ).toBeDisabled();
  });

  it("an NFT send resolves the route on the NFT's network once it is active", async () => {
    mockActiveAccount = { id: 'watch', address: 'WATCH', type: 'watch' };
    mockCurrentNetwork = ALGO;
    mockRouteParams = {
      nftToken: {
        contractId: 1,
        tokenId: '1',
        networkId: ALGO,
        metadata: { name: 'Test NFT' },
      },
    } as never;
    const view = await render(<SendScreen />);
    await settle();
    expect(view.queryByTestId('asset-selector')).toBeNull();
    expect(SecureKeyManager.resolveSigningRoute).toHaveBeenLastCalledWith(
      'WATCH',
      ALGO
    );
  });

  it('a non-WATCH account adds no route lookup', async () => {
    await render(<SendScreen />);
    await settle();
    expect(SecureKeyManager.resolveSigningRoute).not.toHaveBeenCalled();
  });
});

describe('post-quantum send', () => {
  const PQ = { id: 'pq', address: 'PQ_ADDR', type: 'falcon' };
  const OLD_U1_COPY = "Sending from post-quantum accounts isn't enabled yet";

  beforeEach(() => {
    // The service estimate follows the signer: 3x the minimum fee for a
    // post-quantum sender (pqFees.estimate.test.ts pins the service side).
    mockEstimateTransactionCost.mockImplementation(
      async (params: { from: string }) => ({
        fee: params.from === PQ.address ? 3000 : 1000,
      })
    );
  });

  /** Render Send for the account and fill a valid recipient and amount. */
  async function filledSend(account: {
    id: string;
    address: string;
    type?: string;
  }) {
    mockActiveAccount = account;
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };
    const screen = await render(<SendScreen />);
    await settle();

    const recipient = require('algosdk').generateAccount().addr.toString();
    jest
      .mocked(require('@/utils/address').resolveAddressOrName)
      .mockResolvedValue(recipient);
    await fireEvent.changeText(
      screen.getByPlaceholderText('Enter address'),
      recipient
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await settle();
    await fireEvent.changeText(
      screen.getByPlaceholderText(AMOUNT_PLACEHOLDER),
      '0.1'
    );
    await settle();
    return screen;
  }

  /** Run the send handler as a press would. */
  async function runSend() {
    const send = mockButtonPress.get('Send Transaction');
    expect(send).toBeDefined();
    await act(async () => {
      await send!();
    });
  }

  it('a post-quantum account can send: no disabled notice, the button is enabled', async () => {
    const screen = await filledSend(PQ);
    expect(screen.queryByText(OLD_U1_COPY)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Send Transaction' })
    ).not.toBeDisabled();
    expect(screen.queryByText(/This is a watch-only account/)).toBeNull();
  });

  it('the send handler validates and reaches the confirmation for a post-quantum account', async () => {
    const { TransactionService } = require('@/services/transactions');
    await filledSend(PQ);
    jest.mocked(TransactionService.validateTransaction).mockClear();

    await runSend();

    expect(TransactionService.validateTransaction).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ amount: '0.1' })
    );
  });

  it('shows the Falcon fee (0.003 at a minimum fee of 0.001)', async () => {
    const screen = await filledSend(PQ);
    expect(mockEstimateTransactionCost).toHaveBeenCalledWith(
      expect.objectContaining({ from: PQ.address })
    );
    expect(screen.getByText(/Estimated Fee: 0\.003/)).toBeTruthy();
  });

  it('Max, once the fee is estimated, leaves exactly the minimum balance', async () => {
    const screen = await filledSend(PQ);
    await fireEvent.press(await screen.findByLabelText(MAX_LABEL));
    // 5_000_000 - 3000 (Falcon fee) - 900_000 (minimum balance).
    expect(screen.getByPlaceholderText(AMOUNT_PLACEHOLDER).props.value).toBe(
      '4.097'
    );
    await settle();
  });

  it('keeps the Max amount in the field and confirmation when Send reprices it', async () => {
    const screen = await filledSend(PQ);
    await fireEvent.press(screen.getByLabelText(MAX_LABEL));
    await settle();
    const amount = screen.getByPlaceholderText(AMOUNT_PLACEHOLDER);
    expect(amount.props.value).toBe('4.097');
    mockEstimateTransactionCost.mockResolvedValue({ fee: 2000 });

    await runSend();
    await settle();

    expect(screen.getByText(/Estimated Fee: 0\.002/)).toBeTruthy();
    expect(amount.props.value).toBe('4.097');
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ amount: '4.097', estimatedFee: 2000 })
    );
  });

  it('a press with a higher fee corrects Max, also when the send is refused', async () => {
    const { TransactionService } = require('@/services/transactions');
    const screen = await filledSend(PQ);
    await fireEvent.press(await screen.findByLabelText(MAX_LABEL));
    await settle();
    mockEstimateTransactionCost.mockResolvedValue({ fee: 6000 });
    jest
      .mocked(TransactionService.validateTransaction)
      .mockResolvedValueOnce(['Not enough']);

    await runSend();

    expect(mockNavigate).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByLabelText(MAX_LABEL));
    expect(screen.getByPlaceholderText(AMOUNT_PLACEHOLDER).props.value).toBe(
      '4.094'
    );
    await settle();
  });

  it('an ed25519 account: the fee and Max are unchanged', async () => {
    const screen = await filledSend({
      id: 'a1',
      address: 'ADDR_VOI',
      type: 'standard',
    });
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();
    await fireEvent.press(await screen.findByLabelText(MAX_LABEL));
    expect(screen.getByPlaceholderText(AMOUNT_PLACEHOLDER).props.value).toBe(
      '4.099'
    );
    await settle();
  });
});

it('passes its route and navigator keys when scanning a recipient', async () => {
  const view = await render(<SendScreen />);
  await settle();
  await fireEvent.press(view.getByLabelText('Scan recipient QR code'));
  expect(mockNavigate).toHaveBeenCalledWith('QRScanner', {
    returnTo: { routeKey: 'send-route', navigatorKey: 'home-stack' },
  });
});

it('gives the asset selector its own row above the amount label', async () => {
  const view = await render(<SendScreen />);
  const row = view.getByTestId('asset-selector').parent!;
  const label = view.getByText('Amount (VOI)');
  expect(row.children).toHaveLength(1);
  const card = label.parent!;
  expect(card.children[card.children.indexOf(label) - 1]).toBe(row);
});

it('requests scroll updates every 16 ms for the header frost', async () => {
  const view = await render(<SendScreen />);
  expect(
    formScroll(view.getByPlaceholderText('Enter address')).props
  ).toMatchObject({
    onScroll: expect.any(Function),
    scrollEventThrottle: 16,
  });
});

describe('canonical send recipients', () => {
  const resolver = jest.mocked(resolveAddressOrName);
  const flushDebounce = () =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(600);
    });

  beforeEach(() => {
    jest.useFakeTimers();
    mockActiveAccount = { id: 'a1', address: 'ADDR_VOI', type: 'standard' };
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockAlgodAmounts[VOI] = 5_000_000n;
  });

  afterEach(() => {
    resolver.mockReset().mockResolvedValue('');
    jest.useRealTimers();
  });

  it('pins Send and opens only transaction confirmation on one press', async () => {
    const { canonical } = addressSpellings();
    resolver.mockImplementation(async (input) => input);
    mockRouteParams = { recipient: canonical };
    const view = await render(
      <TabBarInsets bottom={34}>
        <SendScreen />
      </TabBarInsets>
    );
    await flushDebounce();
    const send = () => view.getByRole('button', { name: 'Send Transaction' });
    const amount = view.getByPlaceholderText(/^0\./);
    expectPinnedAction(
      amount,
      view.getByTestId('send-footer'),
      send(),
      undefined
    );
    expect(send()).toBeDisabled();
    await fireEvent.changeText(amount, '1');
    expect(send()).toBeEnabled();
    await fireEvent.press(send());
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ recipient: canonical })
    );
    expect(TransactionService.signTransaction).not.toHaveBeenCalled();
    expect(SecureKeyManager.signTransaction).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('disables the footer while validating a send and ignores a second press', async () => {
    resolver.mockImplementation(async (input) => input);
    mockRouteParams = {
      recipient: addressSpellings().canonical,
      amount: '100000',
    };
    const view = await render(
      <TabBarInsets bottom={34}>
        <SendScreen />
      </TabBarInsets>
    );
    await flushDebounce();
    const footer = within(view.getByTestId('send-footer'));
    const validation = makeDeferred<string[]>();
    jest
      .mocked(TransactionService.validateTransaction)
      .mockReturnValueOnce(validation.promise);
    await act(async () => {
      void fireEvent.press(footer.getByText('Send Transaction'));
    });
    const busy = footer.getByText('Sending...');
    expect(busy).toBeDisabled();
    await fireEvent.press(busy);
    expect(TransactionService.validateTransaction).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();
    await act(async () => validation.resolve([]));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('prefills and confirms the canonical route recipient', async () => {
    const { canonical, alternatives } = addressSpellings();
    resolver.mockImplementation(async (input) => input);
    mockRouteParams = { recipient: alternatives[0], amount: '100000' };
    const view = await render(<SendScreen />);
    await flushDebounce();
    await fireEvent.press(view.getByText('Send Transaction'));
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ recipient: canonical })
    );
    expect(view.getByPlaceholderText('Enter address').props.value).toBe(
      canonical
    );
    expect(resolver).not.toHaveBeenCalled();
  });

  it('takes a typed non-canonical address at once and confirms the canonical recipient', async () => {
    const { canonical, alternatives } = addressSpellings();
    const view = await render(<SendScreen />);
    await fireEvent.changeText(
      view.getByPlaceholderText('Enter address'),
      alternatives[0]
    );
    await fireEvent.changeText(
      view.getByPlaceholderText(AMOUNT_PLACEHOLDER),
      '0.1'
    );
    await fireEvent.press(view.getByText('Send Transaction'));
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ recipient: canonical })
    );
    await flushDebounce();
    expect(resolver).not.toHaveBeenCalled();
  });
});

it('keeps the recipient, decimal input, Max and Send connected to confirmation', async () => {
  jest.useFakeTimers();
  try {
    mockActiveAccount = { id: 'a1', address: 'ADDR_VOI', type: 'standard' };
    mockBalances[VOI] = bal(VOI, 5_000_000n, 900_000n);
    mockAlgodAmounts[VOI] = 5_000_000n;
    const recipient = require('algosdk').generateAccount().addr.toString();
    jest
      .mocked(require('@/utils/address').resolveAddressOrName)
      .mockResolvedValueOnce(recipient);
    const view = await render(<SendScreen />);
    expect(view.getByText('Recipient Address or Name')).toBeTruthy();
    await fireEvent.changeText(
      view.getByPlaceholderText('Enter address'),
      recipient
    );
    await act(async () => {
      await jest.advanceTimersByTimeAsync(600);
    });
    const amount = view.getByPlaceholderText(AMOUNT_PLACEHOLDER);
    expect(amount.props.keyboardType).toBe('decimal-pad');
    expect(view.getByText('Amount (VOI)')).toBeTruthy();
    await fireEvent.changeText(amount, '1.5');
    expect(amount.props.value).toBe('1.5');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(600);
    });
    await fireEvent.press(view.getByLabelText(MAX_LABEL));
    expect(amount.props.value).toBe('4.099');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(600);
    });
    expect(view.getByText('Send Transaction')).toBeEnabled();
    await act(async () => {
      await mockButtonPress.get('Send Transaction')!();
    });
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ recipient, amount: '4.099' })
    );
  } finally {
    jest.useRealTimers();
  }
});

describe('ASA NFT sends', () => {
  const recipient = require('algosdk').encodeAddress(
    new Uint8Array(32).fill(2)
  );
  const transfer = {
    from: 'ADDR_VOI',
    to: recipient,
    networkId: ALGO,
    assetType: 'asa',
    assetId: 2001,
    amount: 1,
  };
  async function prepare(frozen = false) {
    mockCurrentNetwork = ALGO;
    mockActiveAccount = { id: 'a1', address: 'ADDR_VOI', type: 'standard' };
    mockBalances[ALGO] = bal(ALGO, 5000000n, 900000n);
    mockAlgodAmounts = { [ALGO]: 5000000n };
    mockRouteParams = {
      networkId: ALGO,
      nftToken: {
        networkId: ALGO,
        contractId: 2001,
        tokenId: '2001',
        metadata: { name: 'Ocean' },
        asa: { assetId: 2001, frozen },
      },
    };
    jest
      .mocked(require('@/utils/address').resolveAddressOrName)
      .mockResolvedValue(recipient);
    const view = await render(<SendScreen />);
    await fireEvent.changeText(
      view.getByPlaceholderText('Enter address'),
      recipient
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    return view;
  }
  async function send(frozen = false) {
    const view = await prepare(frozen);
    await fireEvent.press(
      view.getByRole('button', { name: 'Send Transaction' })
    );
    return view;
  }
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('an ASA NFT send validates and confirms an ASA transfer of one unit', async () => {
    const view = await send();
    expect(TransactionService.validateTransaction).toHaveBeenCalledWith(
      expect.objectContaining(transfer),
      mockActiveAccount,
      expect.anything()
    );
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({
        recipient,
        networkId: ALGO,
        amount: '1',
        assetId: 2001,
        assetDecimals: 0,
        assetType: 'asa',
        assetSymbol: 'Ocean',
        nftToken: mockRouteParams?.nftToken,
      })
    );
    expect(view.getByText('Asset ID: 2001')).toBeTruthy();
  });
  it('an NFT send confirms the fee of what is sent, not an estimate still running', async () => {
    mockEstimateTransactionCost.mockImplementation(() => new Promise(() => {}));
    const view = await prepare();
    mockEstimateTransactionCost.mockClear();
    mockEstimateTransactionCost.mockResolvedValue({ fee: 3000 });
    await fireEvent.press(
      view.getByRole('button', { name: 'Send Transaction' })
    );
    expect(mockEstimateTransactionCost.mock.calls).toEqual([
      [expect.objectContaining(transfer)],
    ]);
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ assetId: 2001, estimatedFee: 3000 })
    );
  });
  it.each([
    ['passes', []],
    ['finds an error', ['Recipient must opt-in to receive Ocean.']],
  ])(
    'opens nothing once another tab has the focus, when the validation %s',
    async (_result, errors) => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const view = await prepare();
      const validation = makeDeferred<string[]>();
      jest
        .mocked(TransactionService.validateTransaction)
        .mockReturnValueOnce(validation.promise);
      await act(async () => {
        void fireEvent.press(view.getByText('Send Transaction'));
      });
      // A payment link opens in the Home tab; this form stays mounted in its own.
      mockIsFocused = false;
      await act(async () => validation.resolve(errors));
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
      expect(
        view.getByRole('button', { name: 'Send Transaction' })
      ).toBeEnabled();
    }
  );
  it('an ASA NFT fee estimate uses the ASA path', async () => {
    await prepare();
    expect(mockEstimateTransactionCost).toHaveBeenCalledWith(
      expect.objectContaining(transfer)
    );
  });
  it('a frozen ASA NFT is refused before validation', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await send(true);
    expect(TransactionService.validateTransaction).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(
      expect.any(String),
      "This NFT is frozen by its issuer and can't be sent."
    );
  });
  it('shows the opt-in error and stops before confirmation', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const message = 'Recipient must opt-in to receive Ocean (Asset ID: 2001).';
    jest
      .mocked(TransactionService.validateTransaction)
      .mockResolvedValueOnce([message]);
    await send();
    expect(alert).toHaveBeenCalledWith('Transaction Error', message);
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe('a native send while the balance is not known', () => {
  const recipient = require('algosdk').generateAccount().addr.toString();
  const open = async () => {
    mockRouteParams = { recipient };
    jest.mocked(resolveAddressOrName).mockResolvedValue(recipient);
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.changeText(
      screen.getByPlaceholderText(AMOUNT_PLACEHOLDER),
      '1'
    );
    await settle();
    return screen;
  };
  const expectNoSend = async (screen: Awaited<ReturnType<typeof open>>) => {
    expect(
      screen.getByRole('button', { name: 'Send Transaction' })
    ).toBeDisabled();
    await act(async () => mockButtonPress.get('Send Transaction')?.());
    expect(TransactionService.validateTransaction).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    mockAlgodAmounts = { [VOI]: 5_000_000n, [ALGO]: 3_000_000n };
    jest.mocked(TransactionService.validateTransaction).mockClear();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.mocked(resolveAddressOrName).mockResolvedValue('');
    jest.restoreAllMocks();
  });

  it('says the balance could not be checked, and Retry reads it again', async () => {
    const second = makeDeferred<AccountFunds>();
    mockGetAccountFunds
      .mockRejectedValueOnce(new Error('timeout'))
      .mockReturnValueOnce(second.promise);
    const screen = await open();

    expect(screen.getByText(BALANCE_UNREAD)).toBeTruthy();
    expect(screen.queryByText(/exceeds spendable balance/i)).toBeNull();
    expect(screen.queryByLabelText(MAX_LABEL)).toBeNull();
    await expectNoSend(screen);

    mockLoadAccountBalance.mockClear();
    await fireEvent.press(screen.getByText('Retry'));
    expect(mockGetAccountFunds).toHaveBeenCalledTimes(2);
    // The options come from the store, whose own read may have failed too.
    expect(mockLoadAccountBalance.mock.calls).toEqual([
      [mockActiveAccount!.id, true],
    ]);
    expect(screen.queryByText(BALANCE_UNREAD)).toBeNull();
    expect(screen.queryByText(/exceeds spendable balance/i)).toBeNull();
    await expectNoSend(screen);

    await act(async () => second.resolve(bal(VOI, 5_000_000n, 900_000n)));
    expect(screen.queryByText(BALANCE_UNREAD)).toBeNull();
    expect(screen.getByLabelText(MAX_LABEL)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Send Transaction' })
    ).not.toBeDisabled();
  });

  it('a late failure of the previous account changes nothing', async () => {
    let failFirst!: (error: Error) => void;
    mockGetAccountFunds.mockImplementation((_network, address: string) =>
      address === 'ADDR_VOI'
        ? new Promise((_, reject) => {
            failFirst = reject;
          })
        : Promise.resolve(bal(VOI, 5_000_000n, 900_000n))
    );
    const screen = await open();
    mockActiveAccount = { id: 'a2', address: 'ADDR_OTHER' };
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();
    expect(screen.getByLabelText(MAX_LABEL)).toBeTruthy();
    await act(async () => failFirst(new Error('timeout')));
    expect(screen.queryByText(BALANCE_UNREAD)).toBeNull();
    expect(screen.getByLabelText(MAX_LABEL)).toBeTruthy();
  });

  it('a failure is not carried to the next account', async () => {
    mockGetAccountFunds.mockImplementation((_network, address: string) =>
      address === 'ADDR_VOI'
        ? Promise.reject(new Error('timeout'))
        : new Promise(() => {})
    );
    const screen = await open();
    expect(screen.getByText(BALANCE_UNREAD)).toBeTruthy();
    mockActiveAccount = { id: 'a2', address: 'ADDR_OTHER' };
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();
    expect(screen.queryByText(BALANCE_UNREAD)).toBeNull();
    await expectNoSend(screen);
  });

  it('a failed read hides a balance read earlier for the same account', async () => {
    mockGetAccountFunds
      .mockResolvedValueOnce(bal(VOI, 5_000_000n, 900_000n))
      .mockReturnValueOnce(new Promise(() => {}))
      .mockRejectedValueOnce(new Error('timeout'));
    const screen = await open();
    expect(screen.getByLabelText(MAX_LABEL)).toBeTruthy();
    for (const account of [
      { id: 'a2', address: 'ADDR_OTHER' },
      { id: 'a1', address: 'ADDR_VOI' },
    ]) {
      mockActiveAccount = account;
      await act(async () => {
        await screen.rerender(<SendScreen />);
      });
      await settle();
    }
    expect(screen.getByText(BALANCE_UNREAD)).toBeTruthy();
    expect(screen.queryByLabelText(MAX_LABEL)).toBeNull();
    await expectNoSend(screen);
  });

  it('does not concern a token, whose balance comes with the token', async () => {
    mockGetAccountFunds.mockRejectedValue(new Error('timeout'));
    mockSingleAssets = {
      [`${VOI}:302190`]: {
        assetId: 302190,
        amount: 5_000_000n,
        decimals: 6,
        symbol: 'aUSDC',
        name: 'aUSDC',
        assetType: 'asa',
      },
    };
    mockRouteParams = { recipient, networkId: VOI, asset: '302190' };
    jest.mocked(resolveAddressOrName).mockResolvedValue(recipient);
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '1');
    await settle();
    expect(screen.queryByText(BALANCE_UNREAD)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Send Transaction' })
    ).not.toBeDisabled();
  });
});

describe('a requested token amount that cannot be filled in', () => {
  const MISSING =
    "The requested amount couldn't be filled in. Check it with the person who sent the request.";
  const request = { networkId: VOI, asset: '12345', amount: '1000000' };

  it.each([
    ['the lookup fails', () => Promise.reject(new Error('timeout'))],
    ['the token has no details', () => Promise.resolve(null)],
  ])('says so when %s, and leaves the amount empty', async (_name, lookup) => {
    mockGetAssetInfo.mockImplementation(lookup);
    mockRouteParams = request;
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByText(MISSING)).toBeTruthy();
    expect(screen.getByPlaceholderText(/^0/).props.value).toBe('');

    // The next request starts clean.
    mockRouteParams = { ...request, asset: undefined };
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();
    expect(screen.queryByText(MISSING)).toBeNull();
    expect(screen.getByDisplayValue('1')).toBeTruthy();
  });

  it('says nothing when the request has no amount or it was filled in', async () => {
    mockGetAssetInfo.mockResolvedValue({ params: { decimals: 6 } });
    mockRouteParams = request;
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByDisplayValue('1')).toBeTruthy();
    expect(screen.queryByText(MISSING)).toBeNull();
    mockGetAssetInfo.mockRejectedValue(new Error('timeout'));
    mockRouteParams = { networkId: VOI, asset: '12345' };
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();
    expect(screen.queryByText(MISSING)).toBeNull();
  });

  it('still says so when an amount was typed meanwhile', async () => {
    const lookup = makeDeferred<null>();
    mockGetAssetInfo.mockReturnValue(lookup.promise);
    mockRouteParams = request;
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.changeText(screen.getByPlaceholderText(/^0/), '5');
    await act(async () => lookup.resolve(null));
    await settle();
    expect(screen.getByText(MISSING)).toBeTruthy();
    expect(screen.getByDisplayValue('5')).toBeTruthy();
  });

  it('is filled in late when the field was left empty', async () => {
    const lookup = makeDeferred<{ params: { decimals: number } }>();
    mockGetAssetInfo.mockReturnValue(lookup.promise);
    mockRouteParams = request;
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.changeText(screen.getByPlaceholderText(/^0/), '$5');
    await act(async () => lookup.resolve({ params: { decimals: 6 } }));
    await settle();
    expect(screen.getByDisplayValue('1')).toBeTruthy();
    expect(screen.queryByText(MISSING)).toBeNull();
  });

  it("a previous request's late failure says nothing about the new one", async () => {
    let fail!: (error: Error) => void;
    mockGetAssetInfo.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      })
    );
    mockRouteParams = request;
    const screen = await render(<SendScreen />);
    await settle();
    mockRouteParams = { networkId: VOI, asset: '12345' };
    await act(async () => {
      await screen.rerender(<SendScreen />);
    });
    await settle();
    await act(async () => fail(new Error('timeout')));
    expect(screen.queryByText(MISSING)).toBeNull();
  });

  const pickNative = async (screen: Awaited<ReturnType<typeof render>>) => {
    await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-0`));
    await settle();
  };

  it('a requested amount found after another token is picked is not filled in', async () => {
    let find!: (info: unknown) => void;
    mockGetAssetInfo.mockReturnValue(
      new Promise((resolve) => {
        find = resolve;
      })
    );
    mockRouteParams = request;
    const screen = await render(<SendScreen />);
    await settle();
    await pickNative(screen);
    await act(async () => find({ params: { decimals: 6 } }));
    await settle();
    expect(screen.getByPlaceholderText(/^0/).props.value).toBe('');
    expect(screen.queryByText(MISSING)).toBeNull();
  });

  it('the message goes away when another token is picked', async () => {
    mockGetAssetInfo.mockRejectedValue(new Error('timeout'));
    mockRouteParams = request;
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByText(MISSING)).toBeTruthy();
    await pickNative(screen);
    expect(screen.queryByText(MISSING)).toBeNull();
  });
});

describe('a contract token', () => {
  const TOKEN = 390001;
  const [first, second] = [3, 4].map((fill) =>
    require('algosdk').encodeAddress(new Uint8Array(32).fill(fill))
  );
  const wait = (ms: number) =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  const open = async () => {
    const screen = await render(<SendScreen />);
    await settle();
    return {
      screen,
      typeAmount: (text: string) =>
        fireEvent.changeText(screen.getByPlaceholderText(/^0\./), text),
      typeRecipient: (text: string) =>
        fireEvent.changeText(
          screen.getByPlaceholderText('Enter address'),
          text
        ),
    };
  };

  beforeEach(() => {
    jest.useFakeTimers();
    mockActiveAccount = { id: 'a1', address: 'ADDR_VOI', type: 'standard' };
    mockAlgodAmounts = { [VOI]: 5_000_000n };
    mockSingleAssets = {
      [`${VOI}:${TOKEN}`]: {
        assetId: 0,
        contractId: TOKEN,
        amount: 500_000_000n,
        decimals: 6,
        symbol: 'BUCK',
        assetType: 'arc200',
      },
    };
    mockRouteParams = { networkId: VOI, asset: String(TOKEN) };
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('previews the fee of a contract token once, when amount and recipient are settled', async () => {
    const { screen, typeAmount, typeRecipient } = await open();
    for (const text of ['1', '12', '125']) {
      await typeAmount(text);
      await wait(1_000);
    }
    expect(mockEstimateTransactionCost).not.toHaveBeenCalled();

    await typeRecipient(first);
    await wait(299);
    expect(mockEstimateTransactionCost).not.toHaveBeenCalled();
    await wait(1);
    const estimateTo = (to: string) => [
      expect.objectContaining({
        to,
        amount: 125_000_000n,
        assetType: 'arc200',
        contractId: TOKEN,
      }),
    ];
    expect(mockEstimateTransactionCost.mock.calls).toEqual([estimateTo(first)]);
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();

    await typeRecipient(second);
    expect(screen.queryByText(/Estimated Fee/)).toBeNull();
    await wait(1_000);
    expect(mockEstimateTransactionCost.mock.calls).toEqual([
      estimateTo(first),
      estimateTo(second),
    ]);
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();
  });

  it('gives validation the estimate it already started', async () => {
    const validate = jest
      .mocked(TransactionService.validateTransaction)
      .mockClear()
      .mockResolvedValueOnce([]);
    const { screen, typeAmount, typeRecipient } = await open();
    await typeRecipient(first);
    await typeAmount('125');
    await fireEvent.press(screen.getByText('Send Transaction'));
    await wait(1_000);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockEstimateTransactionCost).toHaveBeenCalledTimes(1);
    expect(validate).toHaveBeenCalledTimes(1);
    expect(validate.mock.calls[0][2]).toBe(
      mockEstimateTransactionCost.mock.results[0].value
    );
  });
});
