/**
 * Swap works on the active network: no picker of its own, a route network
 * that isn't active gets the switch prompt, and the swap's network is checked
 * again right before its own submit. The input balance reads 0 only when it
 * loaded as 0.
 */
import { expectPinnedAction } from '@/__tests__/fixtures/mockKeyboardAwareScrollView';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import { lightTheme } from '@/constants/themes';
import React from 'react';
import {
  Alert,
  Text as MockText,
  TouchableOpacity as MockTouchableOpacity,
  View as MockView,
} from 'react-native';
import { render, fireEvent, act, within } from '@testing-library/react-native';
import * as signer from '@/hooks/usePostQuantumSigner';
import { useSwapNetworkBalance } from '@/hooks/useSwapNetworkBalance';
import { getNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { AppLockSignal } from '@/services/secure/appLockState';
import { lapseEpoch } from '@/services/auth/flowLapse';
import { useNetworkStore } from '@/store/networkStore';
import SwapScreen from '../SwapScreen';

const mockSubmit = jest.fn();
const mockRefreshAllBalances = jest.fn();
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockProviderNetworks: string[] = [];
let mockRouteNetworkId: string | undefined;
const mockDispatch = jest.fn();
const mockAccountA = { id: 'a', address: 'ADDR' };
const mockAccountB = { id: 'b', address: 'ADDR_B' };
const mockAccounts = [mockAccountA, mockAccountB];
let mockAccount = mockAccountA;
const mockGetQuote = jest.fn(async () => ({
  unsignedTransactions: ['AQ=='],
  outputAmount: '1000000',
}));
let mockAssetId = 5;
let mockBalance: {
  amount: bigint;
  assets: { assetId: number; amount: bigint }[];
  unresolvedAssets?: number;
  unresolvedHoldings?: { assetId: number; amount: bigint }[];
  tokensUnavailable?: boolean;
} | null = null;
let mockBalanceError: string | null = null;

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn() },
}));
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({
    params: {
      accountId: 'a',
      assetId: mockAssetId,
      ...(mockRouteNetworkId ? { networkId: mockRouteNetworkId } : {}),
    },
  }),
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
    canGoBack: () => true,
    dispatch: mockDispatch,
    setParams: jest.fn(),
  }),
  CommonActions: { reset: (state: unknown) => ({ type: 'RESET', state }) },
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: (factory: (theme: typeof lightTheme) => unknown) =>
    factory(require('@/constants/themes').lightTheme),
  useThemeColors: () => ({}),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
  useWalletStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({ wallet: { accounts: mockAccounts } }),
    {
      getState: () => ({
        wallet: { accounts: mockAccounts },
        refreshAllBalances: mockRefreshAllBalances,
      }),
    }
  ),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsSwapEnabled: () => true,
}));
jest.mock('@/hooks/useSwapNetworkBalance', () => ({
  useSwapNetworkBalance: jest.fn(() => ({
    balance: mockBalance,
    error: mockBalanceError,
    retry: jest.fn(),
  })),
}));
jest.mock('@/utils/tokenImages', () => ({
  getTokenImageSource: () => null,
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({ submitTransaction: mockSubmit }),
  },
}));
jest.mock('@/services/swap', () => ({
  SwapService: {
    getProvider: (networkId: string) => {
      mockProviderNetworks.push(networkId);
      return {
        getTokenById: async (id: number) => ({
          id,
          symbol: id === 0 || id === 2320775407 ? 'VOI' : 'TKN',
          name: id === 0 ? 'Voi' : 'Token',
          decimals: 6,
        }),
        getQuote: mockGetQuote,
      };
    },
    getProviderInfo: () => ({ name: 'Provider', url: 'https://x.invalid' }),
  },
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/KeyboardAwareScrollView', () =>
  require('@/__tests__/fixtures/mockKeyboardAwareScrollView')
);
jest.mock('@/components/swap/TokenSelector', () => ({
  TokenSelector: ({ accountId }: { accountId: string }) => (
    <MockView testID={`token-selector-${accountId}`} />
  ),
}));
jest.mock('@/components/swap/SwapQuoteDisplay', () => ({
  SwapQuoteDisplay: () => null,
}));
jest.mock('@/components/swap/RouteDetailModal', () => ({
  RouteDetailModal: () => null,
}));
jest.mock('@/components/swap/SlippageSettingsModal', () => ({
  SlippageSettingsModal: () => null,
  getStoredSlippage: async () => 1,
}));
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/common/WaitingForConfirmationModal', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: MockView,
}));
jest.mock('@/components/common/GlassCard', () => ({ GlassCard: MockView }));
jest.mock('@/components/common/GlassButton', () => ({
  GlassButton: (p: {
    onPress: () => void;
    label: string;
    disabled: boolean;
  }) => (
    <MockTouchableOpacity onPress={p.onPress} disabled={p.disabled}>
      <MockText>{p.label}</MockText>
    </MockTouchableOpacity>
  ),
}));
jest.mock('@/components/common/ErrorStateView', () => ({
  ErrorStateView: ({ testID }: { testID?: string }) => {
    const { View } = require('react-native');
    return <View testID={testID} />;
  },
}));

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const PROMPT = 'This request is for Algorand; you are on Voi Network.';
const CHANGED = 'The network changed to Algorand. Nothing was signed or sent.';

let alert: jest.SpyInstance;
beforeEach(() => {
  mockAccount = mockAccountA;
  mockAssetId = 5;
  mockBalance = null;
  mockBalanceError = null;
  mockRouteNetworkId = undefined;
  mockProviderNetworks.length = 0;
  useNetworkStore.setState({ currentNetwork: VOI });
  jest.useFakeTimers();
  AppLockSignal.setUnlocked(true);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockSubmit.mockReset().mockResolvedValue({ txId: 'TXID', confirmed: true });
  mockRefreshAllBalances.mockClear();
  mockNavigate.mockClear();
  mockDispatch.mockClear();
  mockGoBack.mockClear();
});
afterEach(() => {
  AppLockSignal.setUnlocked(false);
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
  useNetworkStore.setState({ currentNetwork: VOI });
});

/** Quote a swap, review it, and return the review params and success callback. */
async function reviewed() {
  const view = await render(<SwapScreen />);
  await act(async () => {});
  await act(async () => {
    fireEvent.changeText(view.getByPlaceholderText('0.0'), '1');
  });
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  await act(async () => {});
  await act(async () => {
    fireEvent.press(view.getByText('Review Swap'));
  });
  const [screen, params] = mockNavigate.mock.calls.at(-1)!;
  expect(screen).toBe('UniversalTransactionSigning');
  const onSuccess = getNavigationCallbacks(params.callbackId)!.onSuccess!;
  return { view, params, onSuccess };
}

it('uses the active account even when the route still names another account', async () => {
  mockAccount = mockAccountB;
  const { view, params, onSuccess } = await reviewed();
  expect(useSwapNetworkBalance).toHaveBeenLastCalledWith('ADDR_B', VOI);
  expect(view.getAllByTestId('token-selector-b')).toHaveLength(2);
  expect(mockGetQuote).toHaveBeenLastCalledWith(
    expect.objectContaining({ userAddress: 'ADDR_B' })
  );
  expect(params.account).toEqual(mockAccountB);

  await act(async () => {
    await onSuccess({ signedTransactions: ['AQ=='], lapseEpoch: lapseEpoch() });
  });
  const reset = mockDispatch.mock.calls[0][0]({});
  expect(reset.type).toBe('RESET');
  expect(reset.state.routes[reset.state.index]).toMatchObject({
    name: 'AssetDetail',
    params: { accountId: 'b' },
  });
});

it('refreshes balances on swap success and again five seconds later after unmount', async () => {
  const { view, onSuccess } = await reviewed();
  await act(async () => {
    await onSuccess({ signedTransactions: ['AQ=='], lapseEpoch: lapseEpoch() });
  });
  const callsBeforeUnmount = mockRefreshAllBalances.mock.calls.length;

  await view.unmount();
  jest.advanceTimersByTime(5000);
  expect(mockRefreshAllBalances.mock.calls).toEqual([
    [{ force: true }],
    [{ force: true }],
  ]);
  expect(callsBeforeUnmount).toBe(1);
});

it('keeps the amount and requotes for the new active account before review', async () => {
  // Keep the signer check stable so only the address change triggers a quote.
  jest.spyOn(signer, 'usePostQuantumSigner').mockReturnValue(false);
  const view = await render(<SwapScreen />);
  await fireEvent.changeText(view.getByPlaceholderText('0.0'), '2');
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  expect(view.getByText('Review Swap')).toBeEnabled();
  expect(mockGetQuote).toHaveBeenLastCalledWith(
    expect.objectContaining({ userAddress: 'ADDR' })
  );

  mockAccount = mockAccountB;
  await view.rerender(<SwapScreen />);
  expect(view.getByPlaceholderText('0.0')).toHaveDisplayValue('2');
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  expect(mockGetQuote).toHaveBeenLastCalledWith(
    expect.objectContaining({ userAddress: 'ADDR_B' })
  );
  expect(useSwapNetworkBalance).toHaveBeenLastCalledWith('ADDR_B', VOI);
  expect(view.getAllByTestId('token-selector-b')).toHaveLength(2);
  await fireEvent.press(view.getByText('Review Swap'));
  expect(mockNavigate).toHaveBeenCalledWith(
    'UniversalTransactionSigning',
    expect.objectContaining({ account: mockAccountB })
  );
});

it('pins Review Swap and disables it before a quote and during submission', async () => {
  const view = await render(
    <TabBarInsets bottom={34}>
      <SwapScreen />
    </TabBarInsets>
  );
  const review = () => view.getByText('Review Swap');
  expectPinnedAction(
    view.getByText(/Powered by/),
    view.getByTestId('swap-footer'),
    review(),
    lightTheme.spacing.xl
  );
  expect(review()).toBeDisabled();
  await fireEvent.changeText(view.getByPlaceholderText('0.0'), '1');
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  expect(review()).toBeEnabled();
  await fireEvent.press(review());
  expect(mockNavigate).toHaveBeenCalledWith(
    'UniversalTransactionSigning',
    expect.objectContaining({ title: 'Confirm Swap' })
  );
  const { callbackId } = mockNavigate.mock.calls[0][1];
  let finish!: () => void;
  mockSubmit.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }).then(() => ({ txId: 'TX', confirmed: true }))
  );
  await act(async () => {
    void getNavigationCallbacks(callbackId)!.onSuccess!({
      signedTransactions: ['AQ=='],
      lapseEpoch: lapseEpoch(),
    });
  });
  expect(review()).toBeDisabled();
  await fireEvent.press(review());
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(mockSubmit).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await act(async () => {
    jest.advanceTimersByTime(5000);
  });
  expect(mockRefreshAllBalances).toHaveBeenCalledWith({ force: true });
});

it('swaps on the active network, with no network picker', async () => {
  useNetworkStore.setState({ currentNetwork: ALGO });
  const { view, params } = await reviewed();
  expect(view.queryByText('network picker')).toBeNull();
  expect(params.networkId).toBe(ALGO);
  expect(mockProviderNetworks.length).toBeGreaterThan(0);
  expect(mockProviderNetworks.every((id) => id === ALGO)).toBe(true);
  await view.unmount();
});

it('a route network that is not active shows the switch prompt; Cancel goes back', async () => {
  mockRouteNetworkId = ALGO;
  const view = await render(<SwapScreen />);
  await act(async () => {});
  expect(view.getByText(PROMPT)).toBeTruthy();
  expect(view.queryByText('Review Swap')).toBeNull();
  expect(mockProviderNetworks).toEqual([]);
  await act(async () => {
    fireEvent.press(view.getByText('Cancel'));
  });
  expect(mockGoBack).toHaveBeenCalledTimes(1);
  await view.unmount();
});

it('on a network without swap shows only a notice, and asks no provider', async () => {
  useNetworkStore.setState({ currentNetwork: 'algorand-testnet' });
  const view = await render(<SwapScreen />);
  await act(async () => {});
  expect(
    view.getByText("Swap Tokens isn't available on Algorand Testnet")
  ).toBeTruthy();
  expect(view.queryByPlaceholderText('0.0')).toBeNull();
  expect(view.queryByText('Review Swap')).toBeNull();
  expect(mockProviderNetworks).toEqual([]);
  await view.unmount();
});

it('a switch after signing withholds the submit and says why', async () => {
  const { view, onSuccess } = await reviewed();
  useNetworkStore.setState({ currentNetwork: ALGO });
  await act(async () => {
    await onSuccess({ signedTransactions: ['AQ=='], lapseEpoch: lapseEpoch() });
  });
  expect(mockSubmit).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0][1]).toBe(CHANGED);
  expect(mockDispatch).not.toHaveBeenCalled();
  await view.unmount();
});

it.each([
  ['has not loaded', null, null, 'Bal: ...'],
  ['failed to load', null, 'offline', 'Bal: —'],
  ['is zero', { amount: 0n, assets: [] }, null, 'Bal: 0'],
  [
    'is among the assets still loading',
    {
      amount: 0n,
      assets: [],
      unresolvedAssets: 1,
      unresolvedHoldings: [{ assetId: 5, amount: 2_000_000n }],
    },
    null,
    'Bal: 2',
  ],
  [
    'is known though a refresh failed',
    { amount: 0n, assets: [{ assetId: 5, amount: 2_000_000n }] },
    'offline',
    'Bal: 2',
  ],
])('a balance that %s', async (_state, balance, error, text) => {
  mockBalance = balance;
  mockBalanceError = error;
  const view = await render(<SwapScreen />);
  await act(async () => {});
  expect(view.getByText(/^Bal: /)).toHaveTextContent(text);
  await view.unmount();
});

it.each([
  ['held, still loading', 5, 'Bal: 2', '2', true],
  ['not held while another loads', 6, 'Bal: 0', '0', false],
])(
  'an input token that is %s',
  async (_state, loadingId, label, max, canSwap) => {
    mockBalance = {
      amount: 0n,
      assets: [],
      unresolvedAssets: 1,
      unresolvedHoldings: [{ assetId: loadingId, amount: 2_000_000n }],
    };
    const view = await render(<SwapScreen />);
    await act(async () => {});
    expect(view.getByText(/^Bal: /)).toHaveTextContent(label);
    const input = view.getByPlaceholderText('0.0');
    await fireEvent.press(view.getByText('MAX'));
    expect(input).toHaveDisplayValue(max);
    const enter = async (amount: string) => {
      await fireEvent.changeText(input, amount);
      await act(async () => {
        jest.advanceTimersByTime(400);
      });
    };
    await enter('3');
    expect(view.getByText('Review Swap')).toBeDisabled();
    await enter('1');
    const review = expect(view.getByText('Review Swap'));
    if (canSwap) review.toBeEnabled();
    else review.toBeDisabled();
    await view.unmount();
  }
);

it('does not claim a zero for an input token that could not be loaded', async () => {
  mockBalance = { amount: 0n, assets: [], tokensUnavailable: true };
  const view = await render(<SwapScreen />);
  await act(async () => {});
  expect(view.getByText(/^Bal: /)).toHaveTextContent('Bal: —');
  expect(view.getByTestId('swap-token-unavailable')).toBeTruthy();
  const input = view.getByPlaceholderText('0.0');
  await fireEvent.changeText(input, '1');
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  await fireEvent.press(view.getByText('MAX'));
  expect(input).toHaveDisplayValue('1');
  expect(view.getByText('Review Swap')).toBeDisabled();
  await view.unmount();
});

it('shows the balance of a loaded token while others could not be loaded', async () => {
  mockBalance = {
    amount: 0n,
    assets: [{ assetId: 5, amount: 2_000_000n }],
    tokensUnavailable: true,
  };
  const view = await render(<SwapScreen />);
  await act(async () => {});
  expect(view.getByText(/^Bal: /)).toHaveTextContent('Bal: 2');
  expect(view.queryByTestId('swap-token-unavailable')).toBeNull();
  await view.unmount();
});

it('shows the pay and receive amounts with their labels on the two quote cards', async () => {
  const view = await render(<SwapScreen />);
  await fireEvent.changeText(view.getByPlaceholderText('0.0'), '2');
  await act(async () => {
    jest.advanceTimersByTime(400);
  });
  const pay = view.getByText('You pay').parent!;
  const receive = view.getByText('You receive').parent!;
  expect(within(pay).getByDisplayValue('2')).toBeVisible();
  expect(within(receive).getByText('1')).toBeVisible();
  expect(pay.props.variant).toBe('medium');
  expect(receive.props.variant).toBe('medium');
});
