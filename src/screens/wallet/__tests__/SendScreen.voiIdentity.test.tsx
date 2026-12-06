import React from 'react';
import { Alert } from 'react-native';
import { resolveAddressOrName } from '@/utils/address';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { render, act, fireEvent } from '@testing-library/react-native';
import type { AccountBalance } from '@/types/wallet';
import { TransactionService } from '@/services/transactions';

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
const mockGetSingleAssetBalance = jest.fn();
const mockNavigate = jest.fn();
const mockButtonPress = new Map<string, () => unknown>();

const mockNetworkConfigs: Record<
  string,
  { name: string; nativeToken: string; capabilities: { envoi: boolean } }
> = {
  [VOI]: { name: 'Voi', nativeToken: 'VOI', capabilities: { envoi: true } },
  [ALGO]: {
    name: 'Algorand',
    nativeToken: 'ALGO',
    capabilities: { envoi: false },
  },
};

jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getAccountBalance: (address: string) =>
        mockGetAccountBalance(networkId, address),
      getAssetInfo: (assetId: number) => mockGetAssetInfo(networkId, assetId),
      getSingleAssetBalance: mockGetSingleAssetBalance,
      estimateTransactionFee: async () => 1000,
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
  // A route network that isn't active gets the switch prompt.
  isNetworkAvailable: () => true,
}));

jest.mock('@/services/transactions', () => ({
  TransactionService: {
    estimateTransactionCost: (...args: unknown[]) =>
      mockEstimateTransactionCost(...args),
    validateTransaction: jest.fn(async () => []),
  },
}));

// Native boundaries unused by validation.
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/security/transactionTracker', () => ({
  TransactionTracker: { validateNewTransaction: async () => [] },
}));
jest.mock('@/services/transactions/arc200', () => ({
  Arc200TransactionService: {
    estimateArc200TransferCost: async () => ({ total: 1000 }),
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
  getEnvoi: () => require('@/services/envoi').EnvoiService.forNetwork(),
  EnvoiService: {
    forNetwork: () => ({ searchNames: jest.fn(async () => []) }),
  },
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
  mockGetSingleAssetBalance.mockResolvedValue(null);
  jest.mocked(TransactionService.validateTransaction).mockResolvedValue([]);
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

it('a payment request for an Algorand asset opened on Algorand offers it', async () => {
  // A scanned request names the asset but not the network: the active one.
  mockCurrentNetwork = ALGO;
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
  // Voi's version of the asset is not offered on Algorand.
  expect(screen.queryByTestId(`asset-option-${VOI}-302190`)).toBeNull();
  await screen.unmount();
});

const PAYEE = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';

/** The selected option, or 'undefined:undefined' (also when none is listed). */
const selectedOf = (screen: Awaited<ReturnType<typeof render>>) =>
  screen.queryByTestId('selected-asset')?.props.children ??
  'undefined:undefined';

const setMappedBalances = (mappings: TokenMapping[]) => {
  jest
    .spyOn(tokenMappingService, 'getTokenMappings')
    .mockResolvedValue(mappings);
  jest
    .spyOn(tokenMappingService, 'getCachedMappings')
    .mockReturnValue(mappings);
  mockMultiNetworkBalance = {
    minBalance: 0n,
    assets: combineAssets(
      [
        { networkId: NetworkId.ALGORAND_MAINNET, balance: mockBalances[ALGO] },
        { networkId: NetworkId.VOI_MAINNET, balance: mockBalances[VOI] },
      ],
      mappings
    ),
  };
};

const token = (networkId: NetworkId, assetId: number) => ({
  networkId,
  assetId,
  symbol: 'TOKEN',
  decimals: 0,
});
const holding = (assetId: number) => ({
  assetId,
  amount: 100n,
  decimals: 0,
  symbol: 'TOKEN',
  assetType: 'asa' as const,
});
const mapping = (
  mappingId: string,
  tokens: TokenMapping['tokens']
): TokenMapping => ({
  mappingId,
  name: mappingId,
  verified: true,
  tokens,
});

const prepareSend = async (screen: Awaited<ReturnType<typeof render>>) => {
  jest.mocked(resolveAddressOrName).mockResolvedValue(PAYEE);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 550));
  });
  await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '1');
  await act(async () => {});
};

// Send is on the active network (Voi here): a route with no network names it
// too, and another network's version of the asset is never offered.
it.each([
  ['only another network', undefined, VOI, 'undefined:undefined'],
  ['the exact route asset', 302190, VOI, `${VOI}:302190`],
  ['another mapped token on the route network', 7, VOI, 'undefined:undefined'],
  ['no route network', undefined, undefined, 'undefined:undefined'],
] as const)(
  'auto-selects for %s',
  async (_name, voiAsset, networkId, selected) => {
    mockBalances[ALGO].assets = [holding(31566704)];
    mockBalances[VOI].assets =
      voiAsset === undefined ? [] : [holding(voiAsset)];
    setMappedBalances([
      mapping('usdc', [
        token(NetworkId.ALGORAND_MAINNET, 31566704),
        token(NetworkId.VOI_MAINNET, 302190),
        token(NetworkId.VOI_MAINNET, 7),
      ]),
    ]);
    mockRouteParams = { asset: '302190', networkId };
    const screen = await render(<SendScreen />);
    await act(async () => {});
    expect(selectedOf(screen)).toBe(selected);
    expect(screen.queryByTestId(`asset-option-${ALGO}-31566704`)).toBeNull();
    await screen.unmount();
  }
);

it('refuses Send when the asset is unavailable on the route network', async () => {
  mockBalances[ALGO].assets = [holding(31566704)];
  setMappedBalances([
    mapping('usdc', [
      token(NetworkId.ALGORAND_MAINNET, 31566704),
      token(NetworkId.VOI_MAINNET, 302190),
    ]),
  ]);
  mockRouteParams = { asset: '302190', networkId: VOI, recipient: PAYEE };
  const alert = jest.spyOn(Alert, 'alert');
  const screen = await render(<SendScreen />);
  await prepareSend(screen);
  await act(async () => {
    await mockButtonPress.get('Send Transaction')!();
  });
  expect(alert).toHaveBeenCalledWith(
    'Not available',
    "You don't hold this asset on Voi."
  );
  expect(mockNavigate).not.toHaveBeenCalled();
  await screen.unmount();
});

it('defaults a native payment request to the route network once it is active', async () => {
  mockCurrentNetwork = ALGO;
  mockRouteParams = { networkId: VOI, recipient: PAYEE, amount: '1000000' };
  const screen = await render(<SendScreen />);
  await act(async () => {});
  // Algorand is active: the switch prompt, not the form.
  expect(screen.queryByTestId('selected-asset')).toBeNull();
  mockCurrentNetwork = VOI;
  await screen.rerender(<SendScreen />);
  await act(async () => {});
  expect(screen.getByTestId('selected-asset').props.children).toBe(`${VOI}:0`);
  await screen.unmount();
});

it('resolves the route asset before another token on the same network', async () => {
  mockBalances[VOI].assets = [holding(5), holding(7)];
  setMappedBalances([
    mapping('wanted', [
      token(NetworkId.VOI_MAINNET, 5),
      token(NetworkId.VOI_MAINNET, 7),
    ]),
  ]);
  mockRouteParams = { assetId: 7, mappingId: 'wanted', networkId: VOI };
  const screen = await render(<SendScreen />);
  await act(async () => {});
  await fireEvent.changeText(screen.getByPlaceholderText(/^0\./), '1');
  expect(mockEstimateTransactionCost).toHaveBeenLastCalledWith(
    expect.objectContaining({ assetId: 7, networkId: VOI })
  );
  await screen.unmount();
});

it('uses the route mapping for an asset detail send when asset ids collide', async () => {
  const otherTokens = [
    token(NetworkId.VOI_MAINNET, 5),
    token(NetworkId.ALGORAND_MAINNET, 9),
  ];
  const other = mapping('other', otherTokens);
  const mappings = [
    other,
    mapping('wanted', [
      token(NetworkId.VOI_MAINNET, 5),
      token(NetworkId.ALGORAND_MAINNET, 7),
    ]),
  ];
  mockBalances[VOI].assets = [holding(5)];
  mockBalances[ALGO].assets = [holding(7), holding(9)];
  setMappedBalances(mappings);
  mockMultiNetworkBalance = {
    minBalance: 0n,
    assets: combineAssets(
      [
        { networkId: NetworkId.VOI_MAINNET, balance: mockBalances[VOI] },
        { networkId: NetworkId.ALGORAND_MAINNET, balance: mockBalances[ALGO] },
      ],
      [mappings[1]]
    ),
  };
  // AssetDetail passes the displayed network's asset id, network and mapping.
  mockRouteParams = {
    assetId: 5,
    mappingId: 'wanted',
    networkId: VOI,
    recipient: PAYEE,
  };
  Object.defineProperty(other, 'tokens', {
    configurable: true,
    get: () => otherTokens,
  });
  const otherTokensRead = jest.spyOn(other, 'tokens', 'get');
  const screen = await render(<SendScreen />);
  await act(async () => {});
  expect(screen.getByTestId('selected-asset').props.children).toBe(`${VOI}:5`);
  // Only the active network's version is offered, from either mapping.
  expect(screen.queryByTestId(`asset-option-${ALGO}-7`)).toBeNull();
  expect(screen.queryByTestId(`asset-option-${ALGO}-9`)).toBeNull();
  await prepareSend(screen);
  expect(mockEstimateTransactionCost).toHaveBeenLastCalledWith(
    expect.objectContaining({ assetId: 5, networkId: VOI })
  );
  await act(async () => {
    await mockButtonPress.get('Send Transaction')!();
  });
  expect(mockNavigate).toHaveBeenCalledWith(
    'TransactionConfirmation',
    expect.objectContaining({ assetId: 5, networkId: VOI, mappingId: 'wanted' })
  );
  // Identical network/id pairs resolve to the same fee asset. Also verify that
  // resolving an explicit mapping never searches the competing mapping.
  expect(otherTokensRead).not.toHaveBeenCalled();
  await screen.unmount();
});

it('keeps a manual pick when changed balances rebuild the options', async () => {
  // Two versions of the asset on the active network; another network's
  // version is never offered.
  const mappings = [
    mapping('usdc', [
      token(NetworkId.VOI_MAINNET, 302190),
      token(NetworkId.VOI_MAINNET, 7),
      token(NetworkId.ALGORAND_MAINNET, 31566704),
    ]),
  ];
  mockBalances[VOI].assets = [holding(302190), holding(7)];
  mockBalances[ALGO].assets = [holding(31566704)];
  setMappedBalances(mappings);
  mockRouteParams = { assetId: 302190, networkId: VOI };
  const screen = await render(<SendScreen />);
  await act(async () => {});
  expect(screen.queryByTestId(`asset-option-${ALGO}-31566704`)).toBeNull();
  await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-7`));
  mockBalances[VOI].assets[1].amount = 200n;
  setMappedBalances(mappings);
  await screen.rerender(<SendScreen />);
  await act(async () => {});
  expect(screen.getByTestId('selected-asset').props.children).toBe(`${VOI}:7`);
  // Changing route asset context clears the manual choice, even within a mapping.
  mockRouteParams = { asset: '302190', networkId: VOI };
  await screen.rerender(<SendScreen />);
  await act(async () => {});
  expect(screen.getByTestId('selected-asset').props.children).toBe(
    `${VOI}:302190`
  );
  await screen.unmount();
});

it('refuses a native request when the named network has no native option', async () => {
  mockCurrentNetwork = ALGO;
  setMappedBalances([mapping('voi', [token(NetworkId.VOI_MAINNET, 0)])]);
  mockRouteParams = { networkId: ALGO, recipient: PAYEE };
  const alert = jest.spyOn(Alert, 'alert');
  const screen = await render(<SendScreen />);
  await prepareSend(screen);
  expect(selectedOf(screen)).toBe('undefined:undefined');
  expect(screen.queryByTestId(`asset-option-${VOI}-0`)).toBeNull();
  await act(async () => {
    await mockButtonPress.get('Send Transaction')!();
  });
  expect(alert).toHaveBeenCalledWith(
    'Not available',
    "You don't hold this asset on Algorand."
  );
  expect(mockNavigate).not.toHaveBeenCalled();
  await screen.unmount();
});

it('clears the previous selection when a new route builds no options', async () => {
  mockRouteParams = { networkId: VOI, recipient: PAYEE };
  const alert = jest.spyOn(Alert, 'alert');
  const screen = await render(<SendScreen />);
  await act(async () => {});
  expect(screen.getByTestId('selected-asset').props.children).toBe(`${VOI}:0`);
  mockRouteParams = { assetId: 999999, networkId: VOI, recipient: PAYEE };
  await screen.rerender(<SendScreen />);
  await prepareSend(screen);
  await act(async () => {
    await mockButtonPress.get('Send Transaction')!();
  });
  expect(alert).toHaveBeenCalledWith(
    'Not available',
    "You don't hold this asset on Voi."
  );
  await screen.unmount();
});

it('uses the generic selection error until the current route options finish loading', async () => {
  mockGetSingleAssetBalance.mockReturnValue(new Promise(() => {}));
  mockRouteParams = { assetId: 999999, networkId: VOI, recipient: PAYEE };
  const alert = jest.spyOn(Alert, 'alert');
  const screen = await render(<SendScreen />);
  await prepareSend(screen);
  await act(async () => {
    await mockButtonPress.get('Send Transaction')!();
  });
  expect(alert).toHaveBeenCalledWith('Error', 'Asset not selected');
  expect(alert).not.toHaveBeenCalledWith('Not available', expect.anything());
  await screen.unmount();
});

it.each(['asset mapping', 'native mapping'] as const)(
  'sends a held mapped ARC-200 through %s as ARC-200 without ASA opt-in',
  async (path) => {
    mockActiveAccount = { id: 'a1', address: PAYEE };
    mockBalances[VOI].assets = [
      {
        assetId: 302190,
        contractId: 302190,
        assetType: 'arc200',
        amount: 3_000_000n,
        decimals: 6,
        symbol: 'aUSDC',
      },
    ];
    const mappings = [
      mapping('usdc', [
        token(NetworkId.VOI_MAINNET, 302190),
        token(NetworkId.ALGORAND_MAINNET, 31566704),
        ...(path === 'native mapping' ? [token(NetworkId.VOI_MAINNET, 0)] : []),
      ]),
    ];
    setMappedBalances(mappings);
    mockRouteParams =
      path === 'asset mapping'
        ? {
            assetId: 302190,
            networkId: VOI,
            mappingId: 'usdc',
            recipient: PAYEE,
          }
        : { networkId: VOI, recipient: PAYEE };
    jest.mocked(SecureKeyManager.getSigningInfo).mockResolvedValue({
      canSign: true,
      signingAddress: PAYEE,
      isRekeyed: false,
      scheme: 'ed25519',
    });
    // Exercise the real validation branches with only external services mocked.
    const realTransactions = jest.requireActual<
      typeof import('@/services/transactions')
    >('@/services/transactions');
    jest
      .mocked(TransactionService.validateTransaction)
      .mockImplementation(
        realTransactions.TransactionService.validateTransaction
      );
    const alert = jest.spyOn(Alert, 'alert');
    const screen = await render(<SendScreen />);
    await act(async () => {});
    if (path === 'native mapping') {
      await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-302190`));
    }
    expect(screen.getByTestId('selected-asset').props.children).toBe(
      `${VOI}:302190`
    );
    await prepareSend(screen);
    await act(async () => {
      await mockButtonPress.get('Send Transaction')!();
    });
    expect(TransactionService.validateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        assetType: 'arc200',
        contractId: 302190,
        assetId: undefined,
        networkId: VOI,
      }),
      expect.anything()
    );
    expect(alert).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith(
      'TransactionConfirmation',
      expect.objectContaining({
        assetType: 'arc200',
        contractId: 302190,
        assetId: 302190,
        networkId: VOI,
      })
    );
    await screen.unmount();
  }
);

it('keeps a mapped ASA send as an ASA', async () => {
  mockCurrentNetwork = ALGO;
  mockBalances[ALGO].assets = [holding(31566704)];
  setMappedBalances([
    mapping('usdc', [
      token(NetworkId.ALGORAND_MAINNET, 31566704),
      token(NetworkId.VOI_MAINNET, 302190),
    ]),
  ]);
  mockRouteParams = { assetId: 31566704, networkId: ALGO, recipient: PAYEE };
  const screen = await render(<SendScreen />);
  await prepareSend(screen);
  await act(async () => {
    await mockButtonPress.get('Send Transaction')!();
  });
  expect(TransactionService.validateTransaction).toHaveBeenCalledWith(
    expect.objectContaining({
      assetType: 'asa',
      assetId: 31566704,
      contractId: undefined,
      networkId: ALGO,
    }),
    expect.anything()
  );
  expect(mockNavigate).toHaveBeenCalledWith(
    'TransactionConfirmation',
    expect.objectContaining({
      assetType: 'asa',
      assetId: 31566704,
      contractId: undefined,
      networkId: ALGO,
    })
  );
  await screen.unmount();
});

it('drops a manual pick when a new payment request names the same asset and network', async () => {
  const mappings = [
    mapping('usdc', [
      token(NetworkId.VOI_MAINNET, 302190),
      token(NetworkId.VOI_MAINNET, 7),
      token(NetworkId.ALGORAND_MAINNET, 31566704),
    ]),
  ];
  mockBalances[VOI].assets = [holding(302190), holding(7)];
  mockBalances[ALGO].assets = [holding(31566704)];
  setMappedBalances(mappings);
  mockRouteParams = {
    assetId: 302190,
    networkId: VOI,
    recipient: PAYEE,
    amount: '1000000',
  };
  const screen = await render(<SendScreen />);
  await act(async () => {});
  await fireEvent.press(screen.getByTestId(`asset-option-${VOI}-7`));
  expect(screen.getByTestId('selected-asset').props.children).toBe(`${VOI}:7`);
  mockRouteParams = {
    assetId: 302190,
    networkId: VOI,
    recipient: PAYEE,
    amount: '5000000',
  };
  await screen.rerender(<SendScreen />);
  await act(async () => {});
  expect(screen.getByTestId('selected-asset').props.children).toBe(
    `${VOI}:302190`
  );
  await screen.unmount();
});

it('selects nothing and lists no previous options while a new route is still building', async () => {
  mockRouteParams = { networkId: VOI, recipient: PAYEE };
  const alert = jest.spyOn(Alert, 'alert');
  const screen = await render(<SendScreen />);
  await act(async () => {});
  expect(screen.getByTestId('selected-asset').props.children).toBe(`${VOI}:0`);
  mockGetSingleAssetBalance.mockReturnValue(new Promise(() => {}));
  mockRouteParams = { assetId: 999999, networkId: VOI, recipient: PAYEE };
  await screen.rerender(<SendScreen />);
  await prepareSend(screen);
  // With no options yet the selector isn't rendered; either way nothing is selected.
  expect(
    screen.queryByTestId('selected-asset')?.props.children ??
      'undefined:undefined'
  ).toBe('undefined:undefined');
  expect(screen.queryByTestId(`asset-option-${VOI}-0`)).toBeNull();
  await act(async () => {
    await mockButtonPress.get('Send Transaction')!();
  });
  expect(alert).toHaveBeenCalledWith('Error', 'Asset not selected');
  expect(mockNavigate).not.toHaveBeenCalled();
  await screen.unmount();
});
