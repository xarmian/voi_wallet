import React from 'react';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { render, act, fireEvent } from '@testing-library/react-native';
import type { AccountBalance } from '@/types/wallet';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

let mockActiveAccount: { id: string; address: string; type?: string } | null;
let mockCurrentNetwork: string;
let mockMultiNetworkBalance: unknown;
let mockRouteParams: Record<string, unknown> | undefined;
let mockBalances: Record<string, AccountBalance>;

const mockGetAccountBalance = jest.fn();
const mockEstimateTransactionCost = jest.fn();
const mockGetAssetInfo = jest.fn();
const mockNavigate = jest.fn();
const mockButtonPress = new Map<string, () => unknown>();

const mockNetworkConfigs: Record<
  string,
  { nativeToken: string; features: { envoi: boolean } }
> = {
  [VOI]: { nativeToken: 'VOI', features: { envoi: true } },
  [ALGO]: { nativeToken: 'ALGO', features: { envoi: false } },
};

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

jest.mock('@/services/envoi', () => ({
  __esModule: true,
  default: { getInstance: () => ({ searchNames: jest.fn(async () => []) }) },
}));

jest.mock('@/utils/address', () => ({
  resolveAddressOrName: jest.fn(async () => ''),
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
  useRoute: () => ({ params: mockRouteParams }),
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: jest.fn(),
    setParams: jest.fn(),
    dispatch: jest.fn(),
  }),
  CommonActions: { navigate: jest.fn() },
  useFocusEffect: () => {},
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

jest.mock('@/components/send/NetworkAssetSelector', () => {
  const { View, Text, Pressable } = require('react-native');
  return {
    __esModule: true,
    default: ({
      options,
      onSelect,
      disabled,
      selectedNetworkId,
      selectedAssetId,
    }: {
      selectedNetworkId?: string;
      selectedAssetId?: number;
      options: { networkId: string; assetId: number }[];
      onSelect: (networkId: string, assetId: number) => void;
      disabled?: boolean;
    }) => (
      <View>
        <Text testID="selected-asset">{`${selectedNetworkId}:${selectedAssetId}`}</Text>
        {options.map((o) => (
          <Pressable
            key={`${o.networkId}-${o.assetId}`}
            testID={`asset-option-${o.networkId}-${o.assetId}`}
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

import tokenMappingService from '@/services/token-mapping';
import { MultiNetworkBalanceService } from '@/services/network/multi-network';
import type { TokenMapping, MappedAsset } from '@/services/token-mapping/types';
import { NetworkId } from '@/types/network';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const combineAssets = (
  MultiNetworkBalanceService as unknown as {
    combineAssets: (
      balances: { networkId: NetworkId; balance: AccountBalance }[],
      mappings: TokenMapping[]
    ) => MappedAsset[];
  }
).combineAssets.bind(MultiNetworkBalanceService);

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await tokenMappingService.clearCache();
  tokenMappingService.updateConfig({ apiUrl: '' });
  mockActiveAccount = { id: 'a1', address: 'ADDR' };
  mockCurrentNetwork = VOI;
  mockRouteParams = undefined;
  mockBalances = {
    [VOI]: {
      address: 'ADDR',
      amount: 5_000_000n,
      minBalance: 100_000n,
      assets: [],
    },
    [ALGO]: {
      address: 'ADDR',
      amount: 2_000_000n,
      minBalance: 100_000n,
      assets: [
        {
          assetId: 2320775407,
          amount: 7_000_000n,
          decimals: 6,
          symbol: 'VOI',
          assetType: 'asa',
        },
      ],
    },
  };
  mockMultiNetworkBalance = {
    minBalance: 200_000n,
    assets: combineAssets(
      [
        { networkId: NetworkId.VOI_MAINNET, balance: mockBalances[VOI] },
        { networkId: NetworkId.ALGORAND_MAINNET, balance: mockBalances[ALGO] },
      ],
      tokenMappingService.getCachedMappings()
    ),
  };
  mockGetAccountBalance.mockImplementation(
    async (networkId: string) => mockBalances[networkId]
  );
  mockEstimateTransactionCost.mockResolvedValue({ fee: 1000 });
  jest.mocked(SecureKeyManager.getSigningInfo).mockResolvedValue({
    canSign: false,
    signingAddress: 'ADDR',
    isRekeyed: false,
    scheme: 'ed25519',
  });
});

afterEach(() => jest.restoreAllMocks());

it.each([
  ['Home send without route params', undefined],
  ['VOI asset screen send', { assetId: 0, mappingId: 'voi-voi' }],
  // Single-network asset detail: the route names the network but no mapping.
  ['asset detail send without a mapping id', { assetId: 0, networkId: VOI }],
])(
  '%s offers and selects Voi native VOI with real mappings',
  async (_name, params) => {
    mockRouteParams = params;
    const screen = await render(<SendScreen />);
    await act(async () => {});
    expect(screen.getByTestId(`asset-option-${VOI}-0`)).toBeTruthy();
    expect(screen.getByTestId('selected-asset').props.children).toBe(
      `${VOI}:0`
    );
    expect(screen.queryByTestId(`asset-option-${ALGO}-2320775407`)).toBeNull();
    await screen.unmount();
  }
);

it('a payment request for an Algorand asset opened on Voi still offers its mapped versions', async () => {
  // A scanned request names the asset but not the network.
  mockBalances[ALGO].assets.push({
    assetId: 31566704,
    amount: 3_000_000n,
    decimals: 6,
    symbol: 'USDC',
    assetType: 'asa',
  });
  mockMultiNetworkBalance = {
    minBalance: 200_000n,
    assets: combineAssets(
      [
        { networkId: NetworkId.VOI_MAINNET, balance: mockBalances[VOI] },
        { networkId: NetworkId.ALGORAND_MAINNET, balance: mockBalances[ALGO] },
      ],
      tokenMappingService.getCachedMappings()
    ),
  };
  mockRouteParams = { asset: '31566704', recipient: 'RECIPIENT' };
  const screen = await render(<SendScreen />);
  await act(async () => {});
  expect(screen.getByTestId(`asset-option-${ALGO}-31566704`)).toBeTruthy();
  expect(screen.getByTestId('selected-asset').props.children).toBe(
    `${ALGO}:31566704`
  );
  await screen.unmount();
});

it('resolves the fee asset through the route mapping when an id collides', async () => {
  const mappings: TokenMapping[] = [
    {
      mappingId: 'other',
      name: 'Other',
      verified: true,
      tokens: [
        {
          networkId: NetworkId.VOI_MAINNET,
          assetId: 5,
          symbol: 'OTHER',
          decimals: 0,
        },
      ],
    },
    {
      mappingId: 'wanted',
      name: 'Wanted',
      verified: true,
      tokens: [
        {
          networkId: NetworkId.ALGORAND_MAINNET,
          assetId: 5,
          symbol: 'WANTED',
          decimals: 0,
        },
        {
          networkId: NetworkId.VOI_MAINNET,
          assetId: 7,
          symbol: 'WANTED',
          decimals: 0,
        },
      ],
    },
  ];
  jest
    .spyOn(tokenMappingService, 'getTokenMappings')
    .mockResolvedValue(mappings);
  mockBalances[VOI].assets = [
    {
      assetId: 5,
      amount: 100n,
      decimals: 0,
      symbol: 'OTHER',
      assetType: 'asa',
    },
    {
      assetId: 7,
      amount: 100n,
      decimals: 0,
      symbol: 'WANTED',
      assetType: 'asa',
    },
  ];
  mockMultiNetworkBalance = {
    minBalance: 0n,
    assets: combineAssets(
      [{ networkId: NetworkId.VOI_MAINNET, balance: mockBalances[VOI] }],
      mappings
    ),
  };
  mockRouteParams = { assetId: 5, mappingId: 'wanted', networkId: VOI };
  const screen = await render(<SendScreen />);
  await act(async () => {});
  mockEstimateTransactionCost.mockClear();
  await fireEvent.changeText(screen.getByPlaceholderText('0.'), '1');
  await act(async () => {});
  expect(mockEstimateTransactionCost).toHaveBeenLastCalledWith(
    expect.objectContaining({ assetId: 7, networkId: VOI })
  );
  await screen.unmount();
});
