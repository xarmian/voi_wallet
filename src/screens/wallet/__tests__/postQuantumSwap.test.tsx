/**
 * Swaps are disabled for a post-quantum-signed account (the aggregator builds
 * the group and sets its fees, which a Falcon signature can't meet). The
 * screen asks the signer's own route before it quotes: a post-quantum signer
 * sees the copy, gets no quote and can't reach the signing screen. An ed25519
 * account is unchanged.
 */
import React from 'react';
import {
  Text as MockText,
  TouchableOpacity as MockTouchableOpacity,
  View as MockView,
} from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import { POST_QUANTUM_SWAP_COPY } from '@/services/secure/falcon/postQuantum';
import SwapScreen from '../SwapScreen';

const mockNavigate = jest.fn();
const mockGetQuote = jest.fn();
const mockResolveSigningRoute = jest.fn();
let mockAccount = { id: 'a', address: 'ADDR' };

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
  useRoute: () => ({ params: { accountId: 'a', assetId: 5 } }),
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: jest.fn(),
    dispatch: jest.fn(),
    setParams: jest.fn(),
  }),
  CommonActions: { reset: (state: unknown) => ({ type: 'RESET', state }) },
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) }),
  useThemeColors: () => ({}),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
  useWalletStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({ wallet: { accounts: [mockAccount] } }),
    {
      getState: () => ({
        wallet: { accounts: [mockAccount] },
        loadAccountBalance: jest.fn(),
        refreshAllBalances: jest.fn(),
      }),
    }
  ),
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsSwapEnabled: () => true,
}));
jest.mock('@/hooks/useSwapNetworkBalance', () => ({
  useSwapNetworkBalance: () => ({
    balance: null,
    error: null,
    retry: jest.fn(),
    refresh: jest.fn(),
  }),
}));
jest.mock('@/utils/tokenImages', () => ({ getTokenImageSource: () => null }));
jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: () => ({ submitTransaction: jest.fn() }) },
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: (...args: unknown[]) =>
      mockResolveSigningRoute(...args),
  },
}));
jest.mock('@/services/token-mapping', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/swap', () => ({
  SwapService: {
    getProvider: () => ({
      getTokenById: async (id: number) => ({
        id,
        symbol: id === 0 ? 'VOI' : 'TKN',
        name: id === 0 ? 'Voi' : 'Token',
        decimals: 6,
      }),
      getQuote: (...args: unknown[]) => mockGetQuote(...args),
    }),
    getProviderInfo: () => ({ name: 'Provider', url: 'https://x.invalid' }),
  },
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock(
  '@/components/common/KeyboardAwareScrollView',
  () =>
    ({ children }: { children: React.ReactNode }) =>
      children
);
jest.mock('@/components/swap/TokenSelector', () => ({
  TokenSelector: () => null,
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
    disabled?: boolean;
  }) => (
    <MockTouchableOpacity onPress={p.onPress} disabled={p.disabled}>
      <MockText>{p.label}</MockText>
    </MockTouchableOpacity>
  ),
}));
jest.mock('@/components/network/NetworkSelector', () => () => null);
jest.mock('@/components/common/ErrorStateView', () => ({
  ErrorStateView: () => null,
}));

beforeEach(() => {
  jest.useFakeTimers();
  mockNavigate.mockClear();
  mockGetQuote.mockReset();
  mockGetQuote.mockResolvedValue({
    unsignedTransactions: ['AQ=='],
    outputAmount: '1000000',
  });
  mockResolveSigningRoute.mockReset();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

/** Enter an amount, let the quote debounce fire, then press Review Swap. */
async function enterAndReview() {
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
  return view;
}

describe('swap and a post-quantum signer', () => {
  it.each([
    [
      'a post-quantum account',
      { kind: 'falcon', signingAccountId: 'pq', signingAddress: 'PQ' },
    ],
    [
      'an account whose post-quantum signer is unavailable',
      { kind: 'unavailable', reason: 'x', postQuantum: true },
    ],
  ])(
    '%s sees the copy, gets no quote and never reaches signing',
    async (_label, route) => {
      mockAccount = { id: 'a', address: 'PQ' };
      mockResolveSigningRoute.mockResolvedValue(route);
      const view = await enterAndReview();
      expect(view.getByText(POST_QUANTUM_SWAP_COPY)).toBeTruthy();
      expect(POST_QUANTUM_SWAP_COPY).toBe(
        "Swaps aren't available for post-quantum accounts yet."
      );
      expect(mockGetQuote).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockResolveSigningRoute).toHaveBeenCalledWith('PQ', 'voi-mainnet');
    }
  );

  it('an ed25519 account quotes and reaches the signing screen as before', async () => {
    mockAccount = { id: 'a', address: 'ADDR' };
    mockResolveSigningRoute.mockResolvedValue({
      kind: 'software',
      signingAddress: 'ADDR',
    });
    const view = await enterAndReview();
    expect(view.queryByText(POST_QUANTUM_SWAP_COPY)).toBeNull();
    expect(mockGetQuote).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith(
      'UniversalTransactionSigning',
      expect.objectContaining({ networkId: 'voi-mainnet' })
    );
  });
});
