/**
 * Send builds on the active network. A route network that isn't active shows
 * the switch prompt in place of the form (Switch goes through
 * ensureActiveNetwork, Cancel goes back); other networks' options are not
 * offered; the name search and the name resolution use the one network.
 */

import React from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

// ---------------------------------------------------------------------------
// Mutable per-test state (all `mock`-prefixed so jest.mock factories may close
// over them; factory functions read them lazily at call time).
// ---------------------------------------------------------------------------
let mockActiveAccount: { id: string; address: string; type?: string } | null;
let mockCurrentNetwork: string;
let mockMultiNetworkBalance: unknown;
let mockRouteParams: Record<string, unknown> | undefined;
let mockTokenMappings: unknown[];
// When set, getTokenMappings waits for it before answering.
let mockTokenMappingsGate: Promise<void> | null;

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
  { name: string; nativeToken: string; capabilities: { envoi: boolean } }
> = {
  [VOI]: {
    name: 'Voi Network',
    nativeToken: 'VOI',
    capabilities: { envoi: true },
  },
  [ALGO]: {
    name: 'Algorand',
    nativeToken: 'ALGO',
    capabilities: { envoi: false },
  },
};
const mockGoBack = jest.fn();
const mockEnsureActiveNetwork = jest.fn(async (_id: string) => {});
const mockForNetwork = jest.fn((_id?: string) => ({
  searchNames: mockSearchNames,
}));
const mockSearchNames = jest.fn(async (_name: string) => [] as unknown[]);
const mockResolveAddressOrName = jest.fn(
  async (_input: string, _networkId?: string) => ''
);

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getAccountBalance: (address: string) =>
        mockGetAccountBalance(networkId, address),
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
  getNetworkConfig: (networkId: string) =>
    mockNetworkConfigs[networkId] ?? mockNetworkConfigs[VOI],
  isNetworkAvailable: (networkId: string) => networkId in mockNetworkConfigs,
}));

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

jest.mock('@/services/token-mapping', () => ({
  __esModule: true,
  default: {
    getCachedMappings: () => mockTokenMappings,
    getTokenMappings: async () => {
      if (mockTokenMappingsGate) await mockTokenMappingsGate;
      return mockTokenMappings;
    },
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

jest.mock('@/services/envoi', () => ({
  __esModule: true,
  getEnvoi: () => mockForNetwork(),
  EnvoiService: {
    forNetwork: (id?: string) => mockForNetwork(id),
  },
}));

jest.mock('@/utils/address', () => ({
  resolveAddressOrName: (input: string, networkId?: string) =>
    mockResolveAddressOrName(input, networkId),
  isLikelyEnvoiName: () => false,
  formatAddress: (a: string) => a,
}));

jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
  useMultiNetworkBalance: () => ({ balance: mockMultiNetworkBalance }),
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
    goBack: mockGoBack,
    canGoBack: () => true,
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
jest.mock('@/components/common/KeyboardAwareScrollView', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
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
        <Pressable accessibilityRole="button" disabled={disabled}>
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
      options: { networkId: string; assetId: number }[];
      selectedAssetId?: number;
      selectedNetworkId?: string;
      onSelect: (networkId: string, assetId: number) => void;
      disabled?: boolean;
    }) => (
      <View>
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

const PROMPT = 'This request is for Algorand; you are on Voi Network.';
const AMOUNT_PLACEHOLDER = '0.000000';
const settle = () => act(async () => {});

const dualNativeMappings = [
  {
    mappingId: 'm0',
    tokens: [
      { networkId: VOI, assetId: 0 },
      { networkId: ALGO, assetId: 0 },
    ],
  },
];
const dualNativeMultiBalance = {
  minBalance: 0n,
  assets: [
    {
      isMapped: true,
      mappingId: 'm0',
      sourceBalances: [
        {
          networkId: VOI,
          balance: {
            assetId: 0,
            amount: 5_000_000n,
            decimals: 6,
            symbol: 'VOI',
            name: 'Voi',
          },
        },
        {
          networkId: ALGO,
          balance: {
            assetId: 0,
            amount: 3_000_000n,
            decimals: 6,
            symbol: 'ALGO',
            name: 'Algo',
          },
        },
      ],
    },
  ],
};

beforeEach(() => {
  mockActiveAccount = { id: 'a1', address: 'ADDR_VOI' };
  mockCurrentNetwork = VOI;
  mockMultiNetworkBalance = { minBalance: 0n, assets: [] };
  mockRouteParams = undefined;
  mockTokenMappings = [];
  mockTokenMappingsGate = null;
  mockGetAccountBalance.mockReset();
  mockGetAccountBalance.mockImplementation(async (networkId: string) => ({
    address: 'ADDR',
    amount: networkId === VOI ? 5_000_000n : 3_000_000n,
    minBalance: 0n,
    assets: [],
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
});

describe('a route network that is not active', () => {
  it('shows the switch prompt instead of the form', async () => {
    mockRouteParams = { networkId: ALGO };
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(screen.getByText('Switch')).toBeTruthy();
    expect(screen.queryByPlaceholderText(AMOUNT_PLACEHOLDER)).toBeNull();
    // Nothing is loaded for the other network while the prompt is up.
    expect(
      mockGetAccountBalance.mock.calls.map(([networkId]) => networkId)
    ).not.toContain(ALGO);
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

  it('an NFT on another network shows the same prompt', async () => {
    mockRouteParams = {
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
    expect(screen.queryByText('NFT Token')).toBeNull();
  });
});

describe('the form on the active network', () => {
  it('offers no option on another network', async () => {
    mockTokenMappings = dualNativeMappings;
    mockMultiNetworkBalance = dualNativeMultiBalance;
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByTestId(`asset-option-${VOI}-0`)).toBeTruthy();
    expect(screen.queryByTestId(`asset-option-${ALGO}-0`)).toBeNull();
  });

  it('builds on the active network when it is Algorand', async () => {
    mockCurrentNetwork = ALGO;
    mockTokenMappings = dualNativeMappings;
    mockMultiNetworkBalance = dualNativeMultiBalance;
    const screen = await render(<SendScreen />);
    await settle();
    expect(screen.getByTestId(`asset-option-${ALGO}-0`)).toBeTruthy();
    expect(screen.queryByTestId(`asset-option-${VOI}-0`)).toBeNull();
    expect(screen.queryByText(PROMPT)).toBeNull();
    const fetched = mockGetAccountBalance.mock.calls.map(([id]) => id);
    expect(fetched).toContain(ALGO);
    expect(fetched).not.toContain(VOI);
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
});
