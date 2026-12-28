import { useFriendsStore } from '@/store/friendsStore';
/**
 * Send builds on the active network. A route network that isn't active shows
 * the switch prompt in place of the form (Switch goes through
 * ensureActiveNetwork, Cancel goes back); other networks' options are not
 * offered; the name search and the name resolution use the one network.
 *
 * The asset options are the active account's balance on the active network
 * (the native token and every held asset), as the wallet store holds it.
 */

import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import {
  render,
  fireEvent,
  act,
  waitFor,
  within,
} from '@testing-library/react-native';
import type { NFTToken } from '@/types/nft';
import type { AccountBalance, AssetBalance } from '@/types/wallet';
import type { useActiveAccountBalance } from '@/store/walletStore';
import { TransactionService } from '@/services/transactions';
import { __resetPeraAssetMetadataForTests } from '@/services/assetMetadata/pera';
import { canonicalAddress } from '@/utils/canonicalAddress';
import { fetchBuffered } from '@/utils/fetchBuffered';

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 402,
    height: 874,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

// ---------------------------------------------------------------------------
// Mutable per-test state (all `mock`-prefixed so jest.mock factories may close
// over them; factory functions read them lazily at call time).
// ---------------------------------------------------------------------------
let mockActiveAccount: { id: string; address: string; type?: string } | null;
let mockCurrentNetwork: string;
let mockRouteParams: Record<string, unknown> | undefined;
// The wallet store's balance for the active account (on the active network),
// and its load state. Typed from the store's hook: with no balance it gives
// undefined, never null.
type StoreBalanceView = ReturnType<typeof useActiveAccountBalance>;
let mockStoreBalance: StoreBalanceView['balance'];
let mockStoreLoading: boolean;
let mockStoreError: string | null;
const mockReloadBalance = jest.fn(async () => {});
const mockGetAccountFunds = jest.fn();
const mockLoadAccountBalance = jest.fn(
  async (_accountId: string, _force?: boolean) => {}
);
// The store hands out one object per state, like its cached selector.
let mockBalanceView: {
  key: unknown[];
  value: StoreBalanceView;
} | null = null;
function mockActiveBalanceView() {
  const key = [mockStoreBalance, mockStoreLoading, mockStoreError];
  if (!mockBalanceView || mockBalanceView.key.some((v, i) => v !== key[i])) {
    const isMissing = !mockStoreBalance && !mockStoreLoading && !mockStoreError;
    mockBalanceView = {
      key,
      value: {
        balance: mockStoreBalance,
        // With no balance and no error the store reads as loading.
        isLoading: mockStoreLoading || isMissing,
        isMissing,
        isBackgroundRefreshing: false,
        isRefreshingStale: false,
        error: mockStoreError,
        reload: mockReloadBalance,
      },
    };
  }
  return mockBalanceView.value;
}

const mockEstimateTransactionCost = jest.fn();
// Shared spy so a test can assert which NETWORK the ARC-0090 prefill resolved
// the asset's decimals against (getInstance(networkId).getAssetInfo(assetId)).
const mockGetAssetInfo = jest.fn();
const mockNavigate = jest.fn();
const mockSetParams = jest.fn();
// The latest onPress each GlassButton rendered with, by label, so a test can
// run a handler the way a press would even while the button is disabled.
const mockButtonPress = new Map<string, () => unknown>();

const mockNetworkConfigs: Record<
  string,
  {
    name: string;
    nativeToken: string;
    capabilities: {
      envoi: boolean;
      names?: { provider: string };
      assetMetadata?: { provider: string; apiUrl: string };
    };
  }
> = {
  [VOI]: {
    name: 'Voi Network',
    nativeToken: 'VOI',
    capabilities: { envoi: true },
  },
  [ALGO]: {
    name: 'Algorand',
    nativeToken: 'ALGO',
    capabilities: {
      envoi: false,
      names: { provider: 'nfd' },
      assetMetadata: { provider: 'pera', apiUrl: 'https://pera.test/v1' },
    },
  },
};
const mockGoBack = jest.fn();
const mockEnsureActiveNetwork = jest.fn(async (_id: string) => {});
const mockForNetwork = jest.fn((id?: string) => ({
  unresolvedMessage:
    id === ALGO
      ? "Name not found, or it can't receive payments (expired or for sale)"
      : 'Name not found',
  searchNames: mockSearchNames,
}));
const mockSearchNames = jest.fn(async (_name: string) => [] as unknown[]);
const mockResolveAddressOrName = jest.fn(
  async (_input: string, _networkId?: string) => ''
);

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getAccountFunds: (address: string, assetId?: number) =>
        mockGetAccountFunds(networkId, address, assetId),
      getAssetInfo: (assetId: number) => mockGetAssetInfo(networkId, assetId),
      getSingleAssetBalance: jest.fn(async () => null),
      getAlgodClient: () => ({
        accountInformation: () => ({
          do: async () => ({ amount: 0, assets: [] }),
        }),
        getAssetByID: () => ({ do: async () => ({ params: {} }) }),
      }),
    }),
  },
}));

jest.mock('@/services/network/config', () => ({
  networkWithCapability: () => 'voi-mainnet',
  getNetworkConfig: (networkId: string) =>
    mockNetworkConfigs[networkId] ?? mockNetworkConfigs[VOI],
  isNetworkAvailable: (networkId: string) => networkId in mockNetworkConfigs,
  networkCapability: (networkId: string, capability: 'assetMetadata') =>
    mockNetworkConfigs[networkId]?.capabilities[capability],
}));
jest.mock('@/utils/fetchBuffered');

jest.mock('@/services/network/ensureActiveNetwork', () => ({
  ensureActiveNetwork: (id: string) => mockEnsureActiveNetwork(id),
}));

jest.mock('@/services/transactions', () => ({
  TransactionService: {
    estimateTransactionCost: (...args: unknown[]) =>
      mockEstimateTransactionCost(...args),
    validateTransaction: jest.fn(async () => []),
  },
}));

jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: jest.fn(async () => null),
    getLedgerSigningInfo: jest.fn(async () => null),
    resolveSigningRoute: jest.fn(async () => ({
      kind: 'unavailable',
      reason: 'Cannot sign transactions for watch-only accounts',
    })),
  },
}));

jest.mock('@/services/names', () => ({
  getNameProvider: (id?: string) => mockForNetwork(id),
}));

jest.mock('@/utils/address', () => ({
  resolveAddressOrName: (input: string, networkId?: string) =>
    mockResolveAddressOrName(input, networkId),
  isLikelyEnvoiName: (input: string, networkId?: string) =>
    networkId === ALGO && input.endsWith('.algo'),
  formatAddress: (a: string) => a,
}));

jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
  useActiveAccountBalance: () => mockActiveBalanceView(),
  useWalletStore: (
    selector: (state: { loadAccountBalance: unknown }) => unknown
  ) => selector({ loadAccountBalance: mockLoadAccountBalance }),
}));

jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => true,
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockCurrentNetwork,
  useCurrentNetworkConfig: () => mockNetworkConfigs[mockCurrentNetwork],
}));

jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ key: 'send-route', params: mockRouteParams }),
  useNavigation: () => ({
    navigate: mockNavigate,
    getState: () => ({ key: 'home-stack' }),
    isFocused: () => true,
    goBack: mockGoBack,
    canGoBack: () => true,
    setParams: mockSetParams,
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

jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () => ({}),
  useThemeColors: () => ({}),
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
jest.mock('@/components/common/UniversalHeader', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({
      title,
      onAccountSelectorPress,
    }: {
      title: string;
      onAccountSelectorPress?: () => void;
    }) => (
      <>
        <Text testID="header-title">{title}</Text>
        <Text onPress={onAccountSelectorPress}>Select account</Text>
      </>
    ),
  };
});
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
        <Pressable accessibilityRole="button" disabled={disabled}>
          <Text>{label}</Text>
        </Pressable>
      );
    },
  };
});
jest.mock('@/components/account/AccountAvatar', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AccountListModal', () => {
  const { Text } = require('react-native');
  return {
    __esModule: true,
    default: ({ isVisible }: { isVisible: boolean }) =>
      isVisible ? <Text>Account list</Text> : null,
  };
});
jest.mock('@/components/account/AddAccountModal', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/account/AccountRecipientModal', () => ({
  __esModule: true,
  default: () => null,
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
      options: { networkId: string; assetId: number; symbol: string }[];
      selectedAssetId?: number;
      selectedNetworkId?: string;
      onSelect: (networkId: string, assetId: number) => void;
      disabled?: boolean;
    }) => (
      <View
        testID="asset-selector"
        accessibilityValue={{ text: `${selectedNetworkId}:${selectedAssetId}` }}
      >
        {options.map((o) => (
          <Pressable
            key={`${o.networkId}-${o.assetId}`}
            testID={`asset-option-${o.networkId}-${o.assetId}`}
            accessibilityLabel={o.symbol}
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

const PROMPT = 'This request is for Algorand; you are on Voi Network.';
const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';

function storeBalance(assets: AssetBalance[]): AccountBalance {
  return { address: 'ADDR_VOI', amount: 5_000_000n, minBalance: 0n, assets };
}
const holding = (assetId: number, symbol = 'TOKEN'): AssetBalance => ({
  assetId,
  amount: 100n,
  decimals: 0,
  symbol,
  assetType: 'asa',
});

const AMOUNT_PLACEHOLDER = '0.000000';
const settle = () => act(async () => {});

beforeEach(() => {
  mockFontScale = 1;
  mockActiveAccount = { id: 'a1', address: 'ADDR_VOI' };
  mockCurrentNetwork = VOI;
  mockRouteParams = undefined;
  mockStoreBalance = storeBalance([]);
  mockStoreLoading = false;
  mockStoreError = null;
  mockReloadBalance.mockClear();
  mockLoadAccountBalance.mockClear();
  mockGetAccountFunds.mockReset();
  mockGetAccountFunds.mockImplementation(async (networkId: string) => ({
    amount: networkId === VOI ? 5_000_000n : 3_000_000n,
    minBalance: 0n,
    assetAmount: 100n,
  }));
  mockEstimateTransactionCost.mockReset();
  mockEstimateTransactionCost.mockResolvedValue({ fee: 1000 });
  mockGetAssetInfo.mockReset();
  mockGetAssetInfo.mockResolvedValue(null);
  mockNavigate.mockReset();
  mockGoBack.mockReset();
  mockEnsureActiveNetwork.mockReset();
  mockEnsureActiveNetwork.mockResolvedValue(undefined);
  mockForNetwork.mockClear();
  mockSearchNames.mockReset();
  mockSearchNames.mockResolvedValue([]);
  mockResolveAddressOrName.mockReset();
  mockResolveAddressOrName.mockResolvedValue('');
  mockButtonPress.clear();
  __resetPeraAssetMetadataForTests();
  // No Pera record unless a test gives one.
  jest.mocked(fetchBuffered).mockResolvedValue({
    ok: false,
    status: 404,
    statusText: '',
    json: async () => null,
  });
});

describe('a route network that is not active', () => {
  it('shows the switch prompt instead of the form', async () => {
    mockRouteParams = { networkId: ALGO, paymentRequest: true };
    const screen = await render(<SendScreen />);
    await settle();
    expect(
      screen.getByText(
        "This request is for Algorand. You're on Voi Network. Switch to Algorand, or use it on Voi Network as it is."
      )
    ).toBeTruthy();
    expect(screen.getByText('Switch')).toBeTruthy();
    expect(screen.queryByPlaceholderText(AMOUNT_PLACEHOLDER)).toBeNull();
    // Nothing is loaded for the other network while the prompt is up.
    expect(
      mockGetAccountFunds.mock.calls.map(([networkId]) => networkId)
    ).not.toContain(ALGO);
  });

  // AssetDetail opens Send with its network; left open across a switch, it
  // is not a payment request and can't be used on the new network.
  it('keeps the switch-only prompt for a Send that is not a payment request', async () => {
    mockRouteParams = { networkId: ALGO, assetId: 31566704, assetName: 'USDC' };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(screen.getByText('Switch')).toBeTruthy();
    expect(screen.queryByText(/^Use on /)).toBeNull();
  });

  it('clears the gate and remembers the request network when staying', async () => {
    mockRouteParams = {
      networkId: ALGO,
      recipient: PAYEE,
      paymentRequest: true,
    };
    const screen = await render(<SendScreen />);
    await fireEvent.press(screen.getByText('Use on Voi Network'));
    expect(mockSetParams.mock.calls[0][0]).toStrictEqual({
      networkId: undefined,
      requestNetworkId: ALGO,
    });
    expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it('Cancel goes back without switching', async () => {
    mockRouteParams = { networkId: ALGO };
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.press(screen.getByText('Cancel'));
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
  });

  it('Switch goes through ensureActiveNetwork with the route network', async () => {
    mockRouteParams = { networkId: ALGO };
    const screen = await render(<SendScreen />);
    await settle();
    await act(async () => {
      fireEvent.press(screen.getByText('Switch'));
    });
    expect(mockEnsureActiveNetwork).toHaveBeenCalledWith(ALGO);
    expect(mockGoBack).not.toHaveBeenCalled();
  });

  it.each([undefined, ALGO])(
    'keeps the switch-only prompt for an NFT with route network %s',
    async (networkId) => {
      mockRouteParams = {
        networkId,
        nftToken: {
          networkId: ALGO,
          contractId: 7,
          tokenId: '1',
          metadata: { name: 'Art' },
        },
      };
      const screen = await render(<SendScreen />);
      await settle();
      expect(screen.getByText(PROMPT)).toBeTruthy();
      expect(screen.queryByText(/^Use on /)).toBeNull();
      expect(screen.queryByText('NFT Token')).toBeNull();
    }
  );
});

describe('the form on the active network', () => {
  const notice =
    "This request was made for Algorand. You're sending on Voi Network: check the asset and amount.";
  it('shows the request network with no asset warning for a native payment', async () => {
    mockRouteParams = {
      requestNetworkId: ALGO,
      recipient: PAYEE,
      amount: '1000000',
    };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.queryByText('Switch')).toBeNull();
    expect(screen.getByPlaceholderText(AMOUNT_PLACEHOLDER).props.value).toBe(
      '1'
    );
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.queryByText(/Asset ID /)).toBeNull();
  });

  it.each([{ asset: '31566704' }, { assetId: 31566704 }])(
    'identifies the asset in the request notice for %j',
    async (asset) => {
      mockRouteParams = { requestNetworkId: ALGO, ...asset };
      const screen = await render(<SendScreen />);
      await settle();
      expect(screen.queryByText('Switch')).toBeNull();
      expect(
        screen.getByText(
          notice +
            ' Asset ID 31566704 on Voi Network may be a different asset, or may not exist.'
        )
      ).toBeTruthy();
    }
  );

  it('offers no option on another network', async () => {
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByTestId(`asset-option-${VOI}-0`)).toBeTruthy();
    expect(screen.queryByTestId(`asset-option-${ALGO}-0`)).toBeNull();
  });

  it('builds on the active network when it is Algorand', async () => {
    mockCurrentNetwork = ALGO;
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByTestId(`asset-option-${ALGO}-0`)).toBeTruthy();
    expect(screen.queryByTestId(`asset-option-${VOI}-0`)).toBeNull();
    expect(screen.queryByText(PROMPT)).toBeNull();
    const fetched = mockGetAccountFunds.mock.calls.map(([id]) => id);
    expect(fetched).toContain(ALGO);
    expect(fetched).not.toContain(VOI);
  });

  it('explains an unresolved Algorand name', async () => {
    mockCurrentNetwork = ALGO;
    const screen = await render(<SendScreen />);
    await fireEvent.changeText(
      screen.getByPlaceholderText('Enter address'),
      'alice.algo'
    );
    expect(
      await screen.findByText(
        "Name not found, or it can't receive payments (expired or for sale)"
      )
    ).toBeTruthy();
    expect(mockSearchNames).toHaveBeenCalledWith('alice.algo');
    expect(mockResolveAddressOrName).toHaveBeenCalledWith('alice.algo', ALGO);
  });

  it('the name search and the name resolution use the same network', async () => {
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.changeText(
      screen.getByPlaceholderText('Enter address'),
      'alice'
    );
    await waitFor(() => expect(mockResolveAddressOrName).toHaveBeenCalled(), {
      timeout: 2000,
    });
    await waitFor(() => expect(mockSearchNames).toHaveBeenCalled(), {
      timeout: 2000,
    });
    const searched = mockForNetwork.mock.calls.map(([id]) => id);
    expect(searched).toEqual(searched.map(() => VOI));
    expect(searched.length).toBeGreaterThan(0);
    expect(mockResolveAddressOrName).toHaveBeenCalledWith('alice', VOI);
  });

  const momFriend = {
    id: 'friend_mom',
    address: PAYEE,
    nickname: 'Mom',
    addedAt: 1,
    isFavorite: false,
    profileLastUpdated: 1,
  };

  it.each([false, true])(
    'uses only Algorand friend suggestions and resolution (NFD saved: %s)',
    async (hasName) => {
      mockCurrentNetwork = ALGO;
      const alice = {
        ...momFriend,
        nickname: undefined,
        envoiName: 'alice.voi',
        avatar: 'voi.png',
        networkNames: hasName
          ? { [ALGO]: { name: 'alice.algo', checkedAt: 1 } }
          : undefined,
      };
      useFriendsStore.setState({ friends: [alice], isInitialized: true });
      try {
        const screen = await render(<SendScreen />);
        await settle();
        const input = screen.getByPlaceholderText('Enter address');
        await fireEvent.changeText(input, 'alic');
        const row = screen.queryByRole('button', { name: /, Friend$/ });
        if (hasName) {
          expect(screen.getByText('alice.algo')).toBeTruthy();
          await fireEvent.press(row!);
          expect(screen.getByText(/Resolved: alice.algo/)).toBeTruthy();
        } else {
          expect(row).toBeNull();
          await fireEvent.changeText(input, PAYEE);
        }
        expect(screen.queryByText(/Resolved: alice.voi/)).toBeNull();
        expect(JSON.stringify(screen.toJSON())).not.toMatch(
          /alice\.voi|voi\.png/
        );
        await screen.unmount();
      } finally {
        useFriendsStore.setState({ friends: [], isInitialized: false });
      }
    }
  );

  it('does not send a typed nickname to the name search or the name lookup', async () => {
    useFriendsStore.setState({ friends: [momFriend], isInitialized: true });
    try {
      const screen = await render(<SendScreen />);
      await settle();
      mockSearchNames.mockClear();
      mockResolveAddressOrName.mockClear();
      await fireEvent.changeText(
        screen.getByPlaceholderText('Enter address'),
        'mom'
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(mockSearchNames).not.toHaveBeenCalled();
      expect(mockResolveAddressOrName).not.toHaveBeenCalled();
      expect(screen.getByText(/Matches one of your nicknames/)).toBeTruthy();
      await screen.unmount();
    } finally {
      useFriendsStore.setState({ friends: [], isInitialized: false });
    }
  });

  const momRow = { name: /^Mom, your nickname.*, Friend$/ };

  it('lists the nickname match without searching or resolving it', async () => {
    useFriendsStore.setState({ friends: [momFriend], isInitialized: true });
    try {
      const screen = await render(<SendScreen />);
      await settle();
      await fireEvent.changeText(
        screen.getByPlaceholderText('Enter address'),
        'mom'
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(screen.getByRole('button', momRow)).toBeTruthy();
      expect(mockSearchNames).not.toHaveBeenCalled();
      expect(mockResolveAddressOrName).not.toHaveBeenCalled();
      await screen.unmount();
    } finally {
      useFriendsStore.setState({ friends: [], isInitialized: false });
    }
  });

  it('selects the friend by address and keeps the nickname local', async () => {
    useFriendsStore.setState({ friends: [momFriend], isInitialized: true });
    try {
      const screen = await render(<SendScreen />);
      await settle();
      const input = screen.getByPlaceholderText('Enter address');
      await fireEvent.changeText(input, 'mom');
      await fireEvent.press(screen.getByRole('button', momRow));
      await settle();
      expect(input.props.value).toBe(PAYEE);
      expect(screen.getByText('Your nickname')).toBeTruthy();
      expect(screen.queryByRole('button', momRow)).toBeNull();
      expect(mockSearchNames.mock.calls.flat()).not.toContainEqual(
        expect.stringMatching(/mom/i)
      );
      expect(mockResolveAddressOrName.mock.calls.flat()).not.toContainEqual(
        expect.stringMatching(/mom/i)
      );
      await screen.unmount();
    } finally {
      useFriendsStore.setState({ friends: [], isInitialized: false });
    }
  });

  it('lists a verified Envoi name once when the remote address matches', async () => {
    const alice = { ...momFriend, nickname: undefined, envoiName: 'alice.voi' };
    useFriendsStore.setState({ friends: [alice], isInitialized: true });
    try {
      mockSearchNames.mockResolvedValueOnce([
        { name: 'alice.voi', address: PAYEE },
      ]);
      const screen = await render(<SendScreen />);
      await settle();
      await fireEvent.changeText(
        screen.getByPlaceholderText('Enter address'),
        'alic'
      );
      await waitFor(() => expect(mockSearchNames).toHaveBeenCalledWith('alic'));
      await settle();
      expect(
        screen.getByRole('button', { name: /^alice\.voi, .*, Friend$/ })
      ).toBeTruthy();
      expect(screen.getAllByText('alice.voi')).toHaveLength(1);
      await screen.unmount();
    } finally {
      useFriendsStore.setState({ friends: [], isInitialized: false });
    }
  });

  it('lists a friend once when the remote result spells its address differently', async () => {
    // The last character carries 2 unused bits: another valid spelling.
    const variant = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
      .split('')
      .map((c) => PAYEE.slice(0, -1) + c)
      .find((a) => a !== PAYEE && canonicalAddress(a) === PAYEE);
    expect(variant).toBeDefined();
    const alice = { ...momFriend, nickname: undefined, envoiName: 'alice.voi' };
    useFriendsStore.setState({ friends: [alice], isInitialized: true });
    try {
      mockSearchNames.mockResolvedValueOnce([
        { name: 'alice.voi', address: variant },
      ]);
      const screen = await render(<SendScreen />);
      await settle();
      await fireEvent.changeText(
        screen.getByPlaceholderText('Enter address'),
        'alic'
      );
      await waitFor(() => expect(mockSearchNames).toHaveBeenCalledWith('alic'));
      await settle();
      expect(
        screen.getByRole('button', { name: /^alice\.voi, .*, Friend$/ })
      ).toBeTruthy();
      expect(screen.getAllByText('alice.voi')).toHaveLength(1);
      await screen.unmount();
    } finally {
      useFriendsStore.setState({ friends: [], isInitialized: false });
    }
  });

  it('hides the friend match when the full address is entered', async () => {
    useFriendsStore.setState({ friends: [momFriend], isInitialized: true });
    try {
      const screen = await render(<SendScreen />);
      await settle();
      const input = screen.getByPlaceholderText('Enter address');
      await fireEvent.changeText(input, PAYEE.slice(0, 8));
      expect(screen.getByRole('button', momRow)).toBeTruthy();
      await fireEvent.changeText(input, PAYEE);
      expect(screen.queryByRole('button', { name: /, Friend$/ })).toBeNull();
      await screen.unmount();
    } finally {
      useFriendsStore.setState({ friends: [], isInitialized: false });
    }
  });

  it('looks nothing up until the friends list has loaded', async () => {
    const initialize = useFriendsStore.getState().initialize;
    let finishLoad = () => {};
    useFriendsStore.setState({
      friends: [],
      isInitialized: false,
      isLoading: false,
      lastError: null,
      initialize: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishLoad = resolve;
          })
      ),
    });
    try {
      const screen = await render(<SendScreen />);
      await settle();
      mockSearchNames.mockClear();
      mockResolveAddressOrName.mockClear();
      await fireEvent.changeText(
        screen.getByPlaceholderText('Enter address'),
        'mom'
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(mockSearchNames).not.toHaveBeenCalled();
      expect(mockResolveAddressOrName).not.toHaveBeenCalled();
      // The list loads and holds the nickname: still nothing goes out.
      await act(async () => {
        useFriendsStore.setState({ friends: [momFriend], isInitialized: true });
        finishLoad();
      });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(mockSearchNames).not.toHaveBeenCalled();
      expect(mockResolveAddressOrName).not.toHaveBeenCalled();
      await screen.unmount();
    } finally {
      useFriendsStore.setState({
        friends: [],
        isInitialized: false,
        initialize,
      });
    }
  });

  it('a failed name search looks the same as one with no match', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const search = async (outcome: () => Promise<unknown[]>) => {
      const screen = await render(<SendScreen />);
      await settle();
      const input = screen.getByPlaceholderText('Enter address');
      mockSearchNames.mockResolvedValueOnce([
        { name: 'alice.voi', address: PAYEE },
      ]);
      await fireEvent.changeText(input, 'alice');
      await waitFor(() => expect(screen.getByText('alice.voi')).toBeTruthy(), {
        timeout: 2000,
      });

      mockSearchNames.mockClear();
      mockResolveAddressOrName.mockClear();
      mockSearchNames.mockImplementationOnce(outcome);
      await fireEvent.changeText(input, 'alicia');
      await waitFor(() => expect(mockSearchNames).toHaveBeenCalled(), {
        timeout: 2000,
      });
      await waitFor(() => expect(mockResolveAddressOrName).toHaveBeenCalled(), {
        timeout: 2000,
      });
      await settle();
      expect(screen.queryByText('alice.voi')).toBeNull();
      const shown = JSON.stringify(screen.toJSON());
      await screen.unmount();
      return shown;
    };

    const failed = await search(() => Promise.reject(new Error('offline')));
    const empty = await search(() => Promise.resolve([]));
    expect(failed).toBe(empty);
  });
});

// Ported from the combined view's Send tests: the same requests, now against
// the active network's own options.
describe('options from the active account balance', () => {
  type Screen = Awaited<ReturnType<typeof render>>;
  /** The selected option as network:asset, or 'undefined:undefined'. */
  const selectedOf = (screen: Screen) => {
    const selected = screen
      .queryAllByTestId(/^asset-option-/)
      .find((option) => option.props.accessibilityState?.selected);
    return selected
      ? String(selected.props.testID).replace(
          /^asset-option-(.*)-(\d+)$/,
          '$1:$2'
        )
      : 'undefined:undefined';
  };
  const prepareSend = async (screen: Screen) => {
    mockResolveAddressOrName.mockResolvedValue(PAYEE);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 550));
    });
    await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '1');
    await settle();
  };
  const pressSend = () =>
    act(async () => {
      await mockButtonPress.get('Send Transaction')!();
    });

  beforeEach(() => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.mocked(TransactionService.validateTransaction).mockClear();
  });
  afterEach(() => jest.restoreAllMocks());

  it('passes the resolved deposit account to confirmation on Algorand', async () => {
    mockCurrentNetwork = ALGO;
    mockResolveAddressOrName.mockResolvedValue(PAYEE);
    const screen = await render(<SendScreen />);
    await fireEvent.changeText(
      screen.getByPlaceholderText('Enter address'),
      'alice.algo'
    );
    expect(
      await screen.findByText('Resolved: alice.algo → AAAAAA...HFKQ')
    ).toBeTruthy();
    await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '1');
    await settle();
    await pressSend();
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({
        networkId: ALGO,
        recipient: PAYEE,
        recipientName: 'alice.algo',
      })
    );
  });

  // The store's balance can be up to 30 s old; opening Send refreshes it, so
  // an asset that just arrived is offered.
  it('refreshes the active account balance when it opens, so a just-received asset is offered', async () => {
    mockRouteParams = { assetId: 7, networkId: VOI };
    const screen = await render(<SendScreen />);
    await settle();
    expect(mockLoadAccountBalance).toHaveBeenCalledTimes(1);
    expect(mockLoadAccountBalance).toHaveBeenCalledWith('a1', true);
    expect(screen.queryByTestId(`asset-option-${VOI}-7`)).toBeNull();
    // The refresh lands with the new holding.
    mockStoreBalance = storeBalance([holding(7)]);
    await screen.rerender(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${VOI}:7`);
    expect(mockLoadAccountBalance).toHaveBeenCalledTimes(1);
  });

  it('drops the resolved recipient as soon as the text changes', async () => {
    mockCurrentNetwork = ALGO;
    mockResolveAddressOrName.mockResolvedValue(PAYEE);
    const screen = await render(<SendScreen />);
    const input = screen.getByPlaceholderText('Enter address');
    await fireEvent.changeText(input, 'alice.algo');
    expect(await screen.findByText(/^Resolved: alice\.algo/)).toBeTruthy();
    await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '1');
    await settle();
    const send = screen.getByRole('button', { name: 'Send Transaction' });
    expect(send).toBeEnabled();

    await fireEvent.changeText(input, 'bob.algo');
    expect(send).toBeDisabled();
    expect(screen.queryByText(/^Resolved/)).toBeNull();
    await pressSend();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Please wait',
      'Resolving recipient name...'
    );
    expect(mockNavigate).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('does not show the label of a scanned payment code as a resolved name', async () => {
    mockRouteParams = { qrResult: `voi://${PAYEE}?label=Shop` };
    const screen = await render(<SendScreen />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    expect(screen.getByPlaceholderText('Enter address').props.value).toBe(
      PAYEE
    );
    expect(screen.getByText('AAAAAA...HFKQ')).toBeTruthy();
    expect(screen.queryByText(/Shop/)).toBeNull();
    await screen.unmount();
  });

  it('refuses Send when the asset is not held on the active network', async () => {
    mockRouteParams = { asset: '302190', networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    await pressSend();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Not available',
      "You don't hold this asset on Voi Network."
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('defaults a native payment request to the route network once it is active', async () => {
    mockCurrentNetwork = ALGO;
    mockRouteParams = { networkId: VOI, recipient: PAYEE, amount: '1000000' };
    const screen = await render(<SendScreen />);
    await settle();
    // Algorand is active: the switch prompt, not the form.
    expect(screen.queryAllByTestId(/^asset-option-/)).toHaveLength(0);
    mockCurrentNetwork = VOI;
    await screen.rerender(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${VOI}:0`);
  });

  it('resolves the route asset before another token on the same network', async () => {
    mockStoreBalance = storeBalance([holding(5), holding(7)]);
    mockRouteParams = { assetId: 7, networkId: VOI };
    const screen = await render(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${VOI}:7`);
    await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '1');
    await settle();
    expect(mockEstimateTransactionCost).toHaveBeenLastCalledWith(
      expect.objectContaining({ assetId: 7, networkId: VOI })
    );
  });

  it('keeps a manual pick when changed balances rebuild the options', async () => {
    mockStoreBalance = storeBalance([holding(302190), holding(7)]);
    mockRouteParams = { assetId: 302190, networkId: VOI };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.queryByTestId(`asset-option-${ALGO}-0`)).toBeNull();
    await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-7`));
    mockStoreBalance = storeBalance([
      holding(302190),
      { ...holding(7), amount: 200n },
    ]);
    await screen.rerender(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${VOI}:7`);
    // Changing the route's asset context clears the manual choice.
    mockRouteParams = { asset: '302190', networkId: VOI };
    await screen.rerender(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${VOI}:302190`);
  });

  it('refuses a native request while the balance is not loaded, and loads it', async () => {
    // With the balance unavailable there is no option at all, native included.
    mockCurrentNetwork = ALGO;
    mockStoreBalance = undefined;
    mockStoreError = 'algod down';
    mockRouteParams = { networkId: ALGO, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    expect(selectedOf(screen)).toBe('undefined:undefined');
    expect(screen.queryByTestId(`asset-option-${ALGO}-0`)).toBeNull();
    mockLoadAccountBalance.mockClear();
    await pressSend();
    // It is read again, so another try can go through.
    expect(mockLoadAccountBalance.mock.calls).toEqual([['a1', true]]);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Still loading',
      'Your balance is still loading. Try again in a moment.'
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('clears the previous selection when a new route has no option', async () => {
    mockRouteParams = { networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${VOI}:0`);
    mockRouteParams = { assetId: 999999, networkId: VOI, recipient: PAYEE };
    await screen.rerender(<SendScreen />);
    await settle();
    await prepareSend(screen);
    await pressSend();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Not available',
      "You don't hold this asset on Voi Network."
    );
  });

  it('names the active network when a request used here names an asset not held', async () => {
    mockRouteParams = {
      requestNetworkId: ALGO,
      asset: '31566704',
      recipient: PAYEE,
      paymentRequest: true,
    };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    await pressSend();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Not available',
      "You don't hold this asset on Voi Network."
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('passes the request asset to confirmation only with the request network', async () => {
    mockStoreBalance = storeBalance([holding(7)]);
    mockRouteParams = { requestNetworkId: ALGO, assetId: 7, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    await pressSend();
    const params = mockNavigate.mock.calls[0][1];
    expect(params.requestNetworkId).toBe(ALGO);
    expect(params.requestAssetId).toBe(7);
    expect(params.assetId).toBe(7);
  });

  it('says an asset is still loading until the balance has loaded', async () => {
    // What the node says of an ARC-200 token: no such ASA is held.
    mockGetAccountFunds.mockResolvedValue({
      amount: 5_000_000n,
      minBalance: 0n,
      assetAmount: null,
    });
    mockStoreBalance = undefined;
    mockStoreLoading = true;
    mockRouteParams = { assetId: 999999, networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    await pressSend();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Still loading',
      expect.any(String)
    );
    expect(Alert.alert).not.toHaveBeenCalledWith(
      'Not available',
      expect.anything()
    );
  });

  // The balance leaves out held assets whose details have not loaded and
  // counts them, so a missing one may still be held.
  describe('while details of held assets are still loading', () => {
    const typeAmount = async (screen: Screen, amount: string) => {
      await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), amount);
      await settle();
    };
    const expectNoAmountError = (screen: Screen) => {
      expect(screen.queryByText('Amount exceeds your balance')).toBeNull();
      expect(screen.queryByText('Enter a valid amount')).toBeNull();
      expect(screen.queryByText(/^Enter an amount/)).toBeNull();
    };

    beforeEach(() => {
      mockStoreBalance = { ...storeBalance([holding(5)]), unresolvedAssets: 2 };
      mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    });

    it('says the asset is still loading, and loads the balance again', async () => {
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      expectNoAmountError(screen);
      await typeAmount(screen, '1.5');
      expectNoAmountError(screen);
      expect(
        screen.getByRole('button', { name: 'Send Transaction' })
      ).toBeEnabled();

      mockLoadAccountBalance.mockClear();
      mockGetAccountFunds.mockClear();
      await pressSend();
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        [
          'Still loading',
          "Some of this account's assets are still loading. Try again in a moment.",
        ],
      ]);
      expect(mockLoadAccountBalance.mock.calls).toEqual([['a1', true]]);
      expect(mockGetAccountFunds.mock.calls).toEqual([[VOI, 'ADDR_VOI', 7]]);
      expect(TransactionService.validateTransaction).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('says the asset is not held when only other assets are loading', async () => {
      mockGetAccountFunds.mockResolvedValue({
        amount: 5_000_000n,
        minBalance: 0n,
        assetAmount: null,
      });
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      await pressSend();
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        ['Not available', expect.stringMatching(/^You don't hold this asset/)],
      ]);
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('says the asset is still loading when the node gives no answer', async () => {
      mockGetAccountFunds.mockRejectedValue(new Error('timed out'));
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      await pressSend();
      expect(Alert.alert).toHaveBeenCalledTimes(1);
      expect(Alert.alert).toHaveBeenCalledWith(
        'Still loading',
        expect.any(String)
      );
    });

    it.each([
      ['held', 100n],
      ['not held', null],
    ])(
      'says nothing when a new request arrived before the node answers "%s"',
      async (_answer, assetAmount) => {
        let answer = () => {};
        mockGetAccountFunds.mockImplementation(
          (_network, _address, assetId?: number) => {
            const funds = { amount: 5_000_000n, minBalance: 0n, assetAmount };
            // Only the question about the asset waits.
            if (assetId === undefined) return Promise.resolve(funds);
            return new Promise((resolve) => {
              answer = () => resolve(funds);
            });
          }
        );
        const screen = await render(<SendScreen />);
        await settle();
        await prepareSend(screen);
        await act(async () => {
          void mockButtonPress.get('Send Transaction')!();
        });
        mockRouteParams = { recipient: PAYEE, amount: '1000000' };
        await screen.rerender(<SendScreen />);
        await act(async () => answer());
        expect(Alert.alert).not.toHaveBeenCalled();
        expect(
          screen.getByRole('button', { name: 'Send Transaction' })
        ).toBeEnabled();
      }
    );

    it('says so for a request that names no network too', async () => {
      mockRouteParams = { assetId: 7, recipient: PAYEE };
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      await pressSend();
      expect(Alert.alert).toHaveBeenCalledWith(
        'Still loading',
        expect.any(String)
      );
    });

    it('selects the asset when it arrives and checks the amount again', async () => {
      const screen = await render(<SendScreen />);
      await settle();
      await typeAmount(screen, '101');
      expectNoAmountError(screen);
      expect(selectedOf(screen)).toBe('undefined:undefined');

      mockStoreBalance = {
        ...storeBalance([holding(5), holding(7)]),
        unresolvedAssets: 1,
      };
      await screen.rerender(<SendScreen />);
      await settle();
      expect(selectedOf(screen)).toBe(`${VOI}:7`);
      expect(screen.getByText('Amount exceeds your balance')).toBeTruthy();
      await typeAmount(screen, '100');
      expectNoAmountError(screen);
    });

    it('estimates the fee once the asset has arrived, not before', async () => {
      mockEstimateTransactionCost.mockClear();
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      await typeAmount(screen, '3');
      expect(mockEstimateTransactionCost).not.toHaveBeenCalled();

      mockStoreBalance = storeBalance([holding(5), holding(7)]);
      await screen.rerender(<SendScreen />);
      await settle();
      expect(mockEstimateTransactionCost).toHaveBeenCalledTimes(1);
      expect(mockEstimateTransactionCost).toHaveBeenCalledWith(
        expect.objectContaining({ assetType: 'asa', assetId: 7, amount: 3n })
      );
      await pressSend();
      expect(mockNavigate).toHaveBeenCalledWith(
        'TransactionConfirmation',
        expect.objectContaining({ assetId: 7, estimatedFee: 1000 })
      );
    });

    it('checks the amount again when the list completes without the asset', async () => {
      const screen = await render(<SendScreen />);
      await settle();
      await typeAmount(screen, '1');
      expectNoAmountError(screen);
      mockStoreBalance = storeBalance([holding(5)]);
      await screen.rerender(<SendScreen />);
      await settle();
      expect(screen.getByText('Amount exceeds your balance')).toBeTruthy();
    });

    it('sends an asset that is already in the list', async () => {
      mockStoreBalance = { ...storeBalance([holding(7)]), unresolvedAssets: 2 };
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      await pressSend();
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(TransactionService.validateTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ assetType: 'asa', assetId: 7, amount: 1n }),
        expect.anything(),
        expect.anything()
      );
      expect(mockNavigate).toHaveBeenCalledWith(
        'TransactionConfirmation',
        expect.objectContaining({ assetId: 7 })
      );
    });

    it('sends the native token as before', async () => {
      mockRouteParams = { networkId: VOI, recipient: PAYEE };
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      await typeAmount(screen, '6');
      expect(screen.getByText(/^Amount exceeds spendable/)).toBeTruthy();
      await typeAmount(screen, '1');
      await pressSend();
      expect(mockNavigate).toHaveBeenCalledWith(
        'TransactionConfirmation',
        expect.objectContaining({ assetType: 'voi' })
      );
    });
  });

  it('does not say that a token is not held when tokens could not be loaded', async () => {
    mockStoreBalance = {
      ...storeBalance([holding(5)]),
      tokensUnavailable: true,
    };
    mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    // The node knows no ARC-200 token, so its answer settles nothing.
    mockGetAccountFunds.mockResolvedValue({
      amount: 5_000_000n,
      minBalance: 0n,
      assetAmount: null,
    });
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    expect(screen.queryByText('Amount exceeds your balance')).toBeNull();
    mockLoadAccountBalance.mockClear();
    await pressSend();
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      [
        "Couldn't load this token",
        "Some of this account's tokens couldn't be loaded. Try again in a moment.",
      ],
    ]);
    expect(mockLoadAccountBalance.mock.calls).toEqual([['a1', true]]);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  describe('a picked token', () => {
    const BUCK = 390001;
    const buck: AssetBalance = {
      assetId: 0,
      contractId: BUCK,
      amount: 500_000_000n,
      decimals: 6,
      symbol: 'BUCK',
      assetType: 'arc200',
    };
    const withoutTokens = (): AccountBalance => ({
      ...storeBalance([]),
      tokensUnavailable: true,
    });
    const amountIn = (screen: Screen) =>
      screen.getByPlaceholderText(/^0\./).props.value;
    const show = async (screen: Screen, balance?: AccountBalance) => {
      mockStoreBalance = balance;
      await screen.rerender(<SendScreen />);
      await settle();
    };
    /** Picks BUCK, types 100, and opens the form ready to send. */
    const pickAndType = async () => {
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-${BUCK}`));
      expect(amountIn(screen)).toBe('');
      await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '100');
      await settle();
      return screen;
    };
    const expectNothingNative = (screen: Screen) => {
      expect(selectedOf(screen)).toBe('undefined:undefined');
      expect(screen.queryByText('Amount (VOI)')).toBeNull();
      expect(screen.queryByText('VOI')).toBeNull();
      expect(screen.queryByText(/^Max:/)).toBeNull();
      expect(screen.queryByText(/^Total:/)).toBeNull();
      expect(
        screen.queryByText(/^(Amount|Enter an?) .*(exceeds|amount)/)
      ).toBeNull();
    };

    beforeEach(() => {
      mockStoreBalance = storeBalance([buck]);
      mockRouteParams = { recipient: PAYEE };
    });

    it('a requested token that is missing is named to the selector', async () => {
      // With no asset named, the selector would show VOI as the chosen one.
      mockStoreBalance = withoutTokens();
      mockRouteParams = { assetId: BUCK, networkId: VOI, recipient: PAYEE };
      const screen = await render(<SendScreen />);
      await settle();
      const chosen = () =>
        screen.getByTestId('asset-selector').props.accessibilityValue.text;
      expect(chosen()).toBe(`${VOI}:${BUCK}`);
      await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-0`));
      expect(chosen()).toBe(`${VOI}:0`);
    });

    it('is not swapped for VOI when a refresh loses it, and comes back with its amount', async () => {
      const screen = await pickAndType();
      mockEstimateTransactionCost.mockClear();
      mockLoadAccountBalance.mockClear();

      await show(screen, withoutTokens());
      expectNothingNative(screen);
      expect(amountIn(screen)).toBe('100');
      expect(screen.getByText(`Amount (Asset ${BUCK})`)).toBeTruthy();

      await pressSend();
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        [
          "Couldn't load this token",
          "Some of this account's tokens couldn't be loaded. Try again in a moment.",
        ],
      ]);
      expect(mockLoadAccountBalance.mock.calls).toEqual([['a1', true]]);
      expect(mockEstimateTransactionCost).not.toHaveBeenCalled();
      expect(TransactionService.validateTransaction).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();

      await show(screen, storeBalance([buck]));
      expect(selectedOf(screen)).toBe(`${VOI}:${BUCK}`);
      expect(amountIn(screen)).toBe('100');
      expect(screen.getByText('Amount (BUCK)')).toBeTruthy();
      await pressSend();
      expect(mockNavigate).toHaveBeenCalledWith(
        'TransactionConfirmation',
        expect.objectContaining({
          amount: '100',
          assetSymbol: 'BUCK',
          assetType: 'arc200',
          contractId: BUCK,
        })
      );
    });

    it('is not swapped for the requested asset, nor named after it', async () => {
      mockStoreBalance = storeBalance([holding(7, 'GOLD'), buck]);
      mockRouteParams = {
        assetId: 7,
        networkId: VOI,
        assetName: 'Gold Token',
        recipient: PAYEE,
      };
      const screen = await pickAndType();
      await show(screen, {
        ...storeBalance([holding(7, 'GOLD')]),
        tokensUnavailable: true,
      });
      expectNothingNative(screen);
      expect(screen.queryByText(/Gold/i)).toBeNull();
      expect(screen.getByText(`Amount (Asset ${BUCK})`)).toBeTruthy();
      await pressSend();
      expect(Alert.alert).toHaveBeenCalledWith(
        "Couldn't load this token",
        expect.any(String)
      );
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('is said not to be held when a complete list lacks it', async () => {
      const screen = await pickAndType();
      mockEstimateTransactionCost.mockClear();
      await show(screen, storeBalance([]));
      expectNothingNative(screen);
      expect(
        screen.getByRole('button', { name: 'Send Transaction' })
      ).toBeEnabled();
      await pressSend();
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([
        ['Not available', "You don't hold this asset on Voi Network."],
      ]);
      expect(mockEstimateTransactionCost).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('can be replaced by another pick, which clears the amount', async () => {
      const screen = await pickAndType();
      await show(screen, withoutTokens());
      await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-0`));
      expect(selectedOf(screen)).toBe(`${VOI}:0`);
      expect(amountIn(screen)).toBe('');
      expect(screen.getByText('Amount (VOI)')).toBeTruthy();
    });

    it('has its fee estimated as itself, not as VOI', async () => {
      await pickAndType();
      // The preview of a contract token waits for the inputs to settle.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      expect(mockEstimateTransactionCost).toHaveBeenLastCalledWith(
        expect.objectContaining({
          assetType: 'arc200',
          contractId: BUCK,
          amount: 100_000_000n,
        })
      );
    });

    it('keeps its amount across a change of account, and is not swapped there', async () => {
      const screen = await pickAndType();
      mockActiveAccount = { id: 'a2', address: 'ADDR_OTHER' };
      await show(screen, undefined);
      expect(screen.queryByText('Amount (VOI)')).toBeNull();
      await show(screen, storeBalance([]));
      expectNothingNative(screen);
      expect(amountIn(screen)).toBe('100');
      await pressSend();
      expect(Alert.alert).toHaveBeenCalledWith(
        'Not available',
        "You don't hold this asset on Voi Network."
      );
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it.each([
      ['VOI', `algorand://${PAYEE}?amount=5000000`],
      ['the token', `algorand://${PAYEE}?amount=5000000&asset=${BUCK}`],
    ])(
      'gets no amount from a scanned request for %s while it is missing',
      async (_what, qrResult) => {
        const screen = await pickAndType();
        await show(screen, withoutTokens());
        mockRouteParams = { recipient: PAYEE, qrResult };
        await show(screen, withoutTokens());
        expect(amountIn(screen)).toBe('100');
      }
    );

    it('says that a scanned amount for it could not be filled in', async () => {
      const screen = await pickAndType();
      mockRouteParams = {
        recipient: PAYEE,
        qrResult: `algorand://${PAYEE}?amount=5000000&asset=${BUCK}`,
      };
      await show(screen, withoutTokens());
      expect(
        screen.getByText(/^The requested amount couldn't be filled in/)
      ).toBeTruthy();
    });

    it('leaves no amount behind when a bare scan opens Send without it', async () => {
      const screen = await pickAndType();
      mockRouteParams = { qrResult: PAYEE };
      await show(screen, storeBalance([buck]));
      expect(selectedOf(screen)).toBe(`${VOI}:0`);
      expect(amountIn(screen)).toBe('');
    });

    it('does not return when an earlier request is opened again', async () => {
      const first = { recipient: PAYEE, amount: '3000000' };
      mockRouteParams = first;
      const screen = await pickAndType();
      mockRouteParams = { recipient: PAYEE, amount: '4000000' };
      await show(screen, storeBalance([buck]));
      expect(selectedOf(screen)).toBe(`${VOI}:0`);
      mockRouteParams = first;
      await show(screen, storeBalance([buck]));
      expect(selectedOf(screen)).toBe(`${VOI}:0`);
      expect(amountIn(screen)).toBe('3');
    });
  });

  it('estimates the fee when a refresh adds the asset to a cached list', async () => {
    mockStoreBalance = storeBalance([holding(5)]);
    mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    mockEstimateTransactionCost.mockClear();
    mockStoreBalance = storeBalance([holding(5), holding(7)]);
    await screen.rerender(<SendScreen />);
    await settle();
    expect(mockEstimateTransactionCost.mock.calls).toEqual([
      [expect.objectContaining({ assetType: 'asa', assetId: 7, amount: 1n })],
    ]);
    // The same assets again: nothing new to price.
    mockStoreBalance = storeBalance([holding(5), holding(7)]);
    await screen.rerender(<SendScreen />);
    await settle();
    expect(mockEstimateTransactionCost).toHaveBeenCalledTimes(1);
  });

  it("drops the previous request's estimate when a request for another asset arrives", async () => {
    mockStoreBalance = storeBalance([holding(5)]);
    mockRouteParams = { recipient: PAYEE, amount: '1000000' };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByText(/Estimated Fee: 0\.001/)).toBeTruthy();

    const landLate: (() => void)[] = [];
    mockEstimateTransactionCost.mockImplementation(
      () =>
        new Promise((resolve) => landLate.push(() => resolve({ fee: 7000 })))
    );
    // Not held, so the options no longer have the asset to send.
    mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    await screen.rerender(<SendScreen />);
    await settle();
    await act(async () => landLate.forEach((land) => land()));
    expect(screen.getByPlaceholderText(/^0\./).props.value).toBe('');
    expect(screen.queryByText(/Estimated Fee/)).toBeNull();
  });

  it('confirms the fee of what is sent, not an estimate still running', async () => {
    mockStoreBalance = storeBalance([holding(7)]);
    mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    mockEstimateTransactionCost.mockImplementation(() => new Promise(() => {}));
    await prepareSend(screen);
    mockEstimateTransactionCost.mockClear();
    mockEstimateTransactionCost.mockResolvedValue({ fee: 3000 });
    await pressSend();
    expect(mockEstimateTransactionCost.mock.calls).toEqual([
      [expect.objectContaining({ to: PAYEE, assetId: 7, amount: 1n })],
    ]);
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ assetId: 7, estimatedFee: 3000 })
    );
  });

  const startPendingSend = async () => {
    let resolveValidation!: (errors: string[]) => void;
    const validation = new Promise<string[]>((resolve) => {
      resolveValidation = resolve;
    });
    jest
      .mocked(TransactionService.validateTransaction)
      .mockReturnValueOnce(validation);
    let sending: unknown;
    await act(async () => {
      sending = mockButtonPress.get('Send Transaction')!();
    });
    expect(TransactionService.validateTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'a1' }),
      expect.anything()
    );
    return (errors: string[]) =>
      act(async () => {
        resolveValidation(errors);
        await sending;
      });
  };

  it.each([
    { kind: 'a token payment', params: { assetId: 7 } },
    {
      kind: 'an NFT',
      params: {
        nftToken: {
          networkId: VOI,
          contractId: 7,
          tokenId: '1',
          owner: 'ADDR_VOI',
          metadataURI: '',
          metadata: { name: 'Art' },
          approved: '',
          mintRound: 1,
          isBurned: false,
        } satisfies NFTToken,
      },
    },
  ])(
    'drops the review for $kind when the account changes during validation',
    async ({ params }) => {
      mockStoreBalance = storeBalance([holding(7)]);
      mockRouteParams = { networkId: VOI, recipient: PAYEE, ...params };
      const screen = await render(<SendScreen />);
      if ('assetId' in params) {
        await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '1');
      }
      const finishValidation = await startPendingSend();
      mockActiveAccount = { id: 'a2', address: 'ADDR_OTHER' };
      await screen.rerender(<SendScreen />);
      await finishValidation([]);
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(Alert.alert).not.toHaveBeenCalled();

      await pressSend();
      expect(mockNavigate).toHaveBeenCalledWith(
        'TransactionConfirmation',
        expect.objectContaining({ fromAccount: mockActiveAccount })
      );
    }
  );

  it('blocks the account list during validation and opens it after an error', async () => {
    mockRouteParams = { recipient: PAYEE, amount: '1000000' };
    const screen = await render(<SendScreen />);
    const finishValidation = await startPendingSend();
    await fireEvent.press(screen.getByText('Select account'));
    expect(screen.queryByText('Account list')).toBeNull();

    await finishValidation(['Insufficient balance']);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Transaction Error',
      'Insufficient balance'
    );
    await fireEvent.press(screen.getByText('Select account'));
    expect(screen.getByText('Account list')).toBeTruthy();
  });

  it("stops when a valid transfer can't be priced, and shows a validation error without waiting for the price", async () => {
    mockStoreBalance = storeBalance([holding(7)]);
    mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    mockEstimateTransactionCost.mockRejectedValue(new Error('offline'));
    await pressSend();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalled();

    jest.mocked(Alert.alert).mockClear();
    // Not even for an estimate that never ends.
    mockEstimateTransactionCost.mockImplementation(() => new Promise(() => {}));
    jest
      .mocked(TransactionService.validateTransaction)
      .mockResolvedValueOnce(['Insufficient ASA balance']);
    await pressSend();
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      ['Transaction Error', 'Insufficient ASA balance'],
    ]);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('does not judge the amount before the balance has loaded', async () => {
    mockStoreBalance = undefined;
    mockStoreLoading = true;
    mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    expect(screen.queryByText('Amount exceeds your balance')).toBeNull();
    await pressSend();
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Still loading',
      expect.any(String)
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it.each([ALGO, VOI, undefined])(
    'passes only a different request network to confirmation (%s)',
    async (requestNetworkId) => {
      mockRouteParams = { requestNetworkId, recipient: PAYEE };
      const screen = await render(<SendScreen />);
      await settle();
      await prepareSend(screen);
      await pressSend();
      expect(mockNavigate).toHaveBeenCalledWith(
        'TransactionConfirmation',
        expect.objectContaining({ networkId: VOI })
      );
      const params = mockNavigate.mock.calls[0][1];
      if (requestNetworkId === ALGO) {
        expect(params.requestNetworkId).toBe(ALGO);
      } else {
        expect(params).not.toHaveProperty('requestNetworkId');
        expect(screen.queryByText(/This request was made for/)).toBeNull();
      }
    }
  );

  it('keeps an ASA named "VOI" as an ASA on Algorand', async () => {
    mockCurrentNetwork = ALGO;
    mockStoreBalance = storeBalance([holding(2320775407, 'VOI')]);
    mockRouteParams = {
      assetId: 2320775407,
      networkId: ALGO,
      recipient: PAYEE,
    };
    const screen = await render(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${ALGO}:2320775407`);
    await prepareSend(screen);
    await pressSend();
    const asAsa = expect.objectContaining({
      assetType: 'asa',
      assetId: 2320775407,
      contractId: undefined,
      networkId: ALGO,
    });
    expect(TransactionService.validateTransaction).toHaveBeenCalledWith(
      asAsa,
      expect.anything(),
      expect.anything()
    );
    expect(mockNavigate).toHaveBeenCalledWith('TransactionConfirmation', asAsa);
  });

  it.each([
    [ALGO, 'its unit name when it has no symbol', undefined, 'GLD', 'GLD'],
    [VOI, 'its symbol over its unit name', 'GOLD', 'GLD', 'GOLD'],
    [ALGO, 'its name when it has neither', undefined, undefined, 'Gold Token'],
  ])(
    'offers and sends an asset on %s under %s',
    async (network, _what, symbol, unitName, label) => {
      mockCurrentNetwork = network;
      mockStoreBalance = storeBalance([
        { ...holding(7), name: 'Gold Token', symbol, unitName },
      ]);
      mockRouteParams = { assetId: 7, networkId: network, recipient: PAYEE };
      const screen = await render(<SendScreen />);
      await settle();
      expect(
        screen.getByTestId(`asset-option-${network}-7`)
      ).toHaveAccessibleName(label);
      await prepareSend(screen);
      await pressSend();
      expect(mockNavigate).toHaveBeenCalledWith(
        'TransactionConfirmation',
        expect.objectContaining({ assetId: 7, assetSymbol: label })
      );
    }
  );

  it('offers and sends an unnamed ASA under its asset ID', async () => {
    mockStoreBalance = storeBalance([
      {
        ...holding(7),
        symbol: undefined,
        unitName: undefined,
        name: undefined,
      },
    ]);
    mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByTestId(`asset-option-${VOI}-7`)).toHaveAccessibleName(
      'Asset 7'
    );
    expect(screen.getByText('Amount (Asset 7)')).toBeTruthy();
    await prepareSend(screen);
    await pressSend();
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ assetId: 7, assetSymbol: 'Asset 7' })
    );
  });

  it('offers and sends an unnamed ARC-200 token under its contract ID', async () => {
    mockStoreBalance = storeBalance([
      {
        ...holding(12, ''),
        name: '',
        assetType: 'arc200',
        contractId: 302190,
      },
    ]);
    mockRouteParams = { assetId: 302190, networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    expect(
      screen.getByTestId(`asset-option-${VOI}-302190`)
    ).toHaveAccessibleName('Asset 302190');
    await prepareSend(screen);
    await pressSend();
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({
        assetId: 302190,
        contractId: 302190,
        assetType: 'arc200',
        assetSymbol: 'Asset 302190',
      })
    );
  });

  it.each([
    ['unit name', undefined, 'GLD'],
    ['symbol', 'GOLD', 'GOLD'],
  ])(
    'labels the amount with the %s of a held asset',
    async (_what, symbol, label) => {
      mockCurrentNetwork = ALGO;
      mockStoreBalance = storeBalance([
        { ...holding(7), symbol, unitName: 'GLD' },
      ]);
      mockRouteParams = {
        assetId: 7,
        networkId: ALGO,
        assetName: 'Gold Token',
      };
      const screen = await render(<SendScreen />);
      await settle();
      expect(screen.getByText(`Amount (${label})`)).toBeTruthy();
    }
  );

  it.each([
    ['name', 'Gold Token', undefined, 'Gold Token'],
    ['name over the route name', 'Gold Token', 'Route Token', 'Gold Token'],
    ['asset ID when nothing names it', undefined, undefined, 'Asset 7'],
  ])(
    'labels a held asset without a symbol or unit name with its %s',
    async (_what, name, assetName, label) => {
      mockStoreBalance = storeBalance([
        { ...holding(7), symbol: undefined, name },
      ]);
      mockRouteParams = { assetId: 7, networkId: VOI, assetName };
      const screen = await render(<SendScreen />);
      await settle();
      expect(screen.getByText(`Amount (${label})`)).toBeTruthy();
    }
  );

  it.each([
    ['symbol of a held asset', [holding(7, 'GOLD')], 'Send GOLD'],
    [
      'asset ID of a held asset nothing names',
      [{ ...holding(7), symbol: undefined, name: undefined }],
      'Send Asset 7',
    ],
    ['asset ID of an asset not held', [], 'Send Asset 7'],
  ])(
    'titles a payment link that names an asset with the %s',
    async (_what, assets, title) => {
      mockStoreBalance = storeBalance(assets);
      mockRouteParams = {
        asset: '7',
        networkId: VOI,
        recipient: PAYEE,
        paymentRequest: true,
      };
      const screen = await render(<SendScreen />);
      await settle();
      expect(screen.getByTestId('header-title')).toHaveTextContent(title);
    }
  );

  it('titles the screen with the route name until another token is picked', async () => {
    mockStoreBalance = storeBalance([holding(7, 'GOLD'), holding(8, 'SLVR')]);
    mockRouteParams = { assetId: 7, networkId: VOI, assetName: 'Gold Token' };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByTestId('header-title')).toHaveTextContent(
      'Send Gold Token'
    );
    await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-8`));
    expect(screen.getByTestId('header-title')).toHaveTextContent('Send SLVR');
  });

  it.each([1, 2])(
    'shrinks only an amount too long for the room beside the unit at font scale %s',
    async (fontScale) => {
      mockFontScale = fontScale;
      mockStoreBalance = storeBalance([{ ...holding(7), decimals: 8 }]);
      mockRouteParams = { assetId: 7, networkId: VOI };
      const screen = await render(<SendScreen />);
      await settle();
      const input = screen.getByPlaceholderText('0.00000000');
      const row = input.parent!;
      const drawn = () => {
        const { fontSize, letterSpacing } = StyleSheet.flatten(
          input.props.style
        );
        return { size: fontSize, spacing: letterSpacing / fontSize };
      };
      const layout = (width: number) => ({
        nativeEvent: { layout: { x: 0, y: 0, width, height: 80 } },
      });
      const display = drawn();
      expect(display).toEqual({ size: 48, spacing: -1.5 / 48 });

      await fireEvent(row, 'layout', layout(337));
      expect(drawn()).toEqual(display);
      await fireEvent(within(row).getByText('TOKEN'), 'layout', layout(118));
      // Empty, the field shows its placeholder.
      const placeholder = drawn();
      expect(placeholder.size).toBeLessThan(48);
      expect(placeholder.spacing).toBeCloseTo(display.spacing, 5);

      await fireEvent.changeText(input, '1');
      expect(drawn()).toEqual(display);
      const width = () => StyleSheet.flatten(input.props.style).width;
      const shortWidth = width();
      await fireEvent.changeText(input, '52796.28672007');
      expect(width()).toBeCloseTo(337 - 8 - 118, 5);
      expect(shortWidth).toBeLessThan(width());
      expect(drawn().size).toBeLessThan(placeholder.size);
      expect(drawn().size * fontScale * 14 * 0.6).toBeLessThan(337 - 8 - 118);
    }
  );

  it("passes Pera's logo to confirmation for an Algorand asset without an image", async () => {
    const logo = 'https://example.com/seven.png';
    jest.mocked(fetchBuffered).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: '',
      json: async () => ({
        asset_id: 7,
        verification_tier: 'verified',
        logo,
      }),
    });
    mockCurrentNetwork = ALGO;
    mockStoreBalance = storeBalance([holding(7)]);
    mockRouteParams = { assetId: 7, networkId: ALGO, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    await pressSend();
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ assetId: 7, assetImageUrl: logo })
    );
  });

  it("passes a Voi asset's own image to confirmation without a request", async () => {
    const imageUrl = 'https://example.com/own.png';
    mockStoreBalance = storeBalance([{ ...holding(7), imageUrl }]);
    mockRouteParams = { assetId: 7, networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    await prepareSend(screen);
    await pressSend();
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({ assetId: 7, assetImageUrl: imageUrl })
    );
    expect(fetchBuffered).not.toHaveBeenCalled();
  });

  it('drops a manual pick when a new payment request names the same asset and network', async () => {
    mockStoreBalance = storeBalance([holding(302190), holding(7)]);
    mockRouteParams = {
      assetId: 302190,
      networkId: VOI,
      recipient: PAYEE,
      amount: '1000000',
    };
    const screen = await render(<SendScreen />);
    await settle();
    await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-7`));
    expect(selectedOf(screen)).toBe(`${VOI}:7`);
    mockRouteParams = {
      assetId: 302190,
      networkId: VOI,
      recipient: PAYEE,
      amount: '5000000',
    };
    await screen.rerender(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${VOI}:302190`);
  });

  it('selects nothing and lists no previous options while the balance reloads for a new route', async () => {
    mockRouteParams = { networkId: VOI, recipient: PAYEE };
    const screen = await render(<SendScreen />);
    await settle();
    expect(selectedOf(screen)).toBe(`${VOI}:0`);
    mockStoreBalance = undefined;
    mockStoreLoading = true;
    mockRouteParams = { assetId: 999999, networkId: VOI, recipient: PAYEE };
    await screen.rerender(<SendScreen />);
    await settle();
    await prepareSend(screen);
    expect(selectedOf(screen)).toBe('undefined:undefined');
    expect(screen.queryByTestId(`asset-option-${VOI}-0`)).toBeNull();
    await pressSend();
    expect(Alert.alert).toHaveBeenCalledWith(
      'Still loading',
      expect.any(String)
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('offers the native token and every held asset', async () => {
    mockStoreBalance = storeBalance([
      holding(5),
      {
        assetId: 302190,
        contractId: 302190,
        assetType: 'arc200',
        amount: 3_000_000n,
        decimals: 6,
        symbol: 'aUSDC',
      },
    ]);
    const screen = await render(<SendScreen />);
    await settle();
    expect(
      screen.queryAllByTestId(/^asset-option-/).map((o) => o.props.testID)
    ).toEqual([
      `asset-option-${VOI}-0`,
      `asset-option-${VOI}-5`,
      `asset-option-${VOI}-302190`,
    ]);
    expect(selectedOf(screen)).toBe(`${VOI}:0`);
  });

  it('loads the balance when the store has none for the account', async () => {
    mockStoreBalance = undefined;
    await render(<SendScreen />);
    await settle();
    expect(mockReloadBalance).toHaveBeenCalledTimes(1);
  });
});
