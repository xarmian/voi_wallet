import { lightTheme } from '@/constants/themes';
import React from 'react';
import algosdk from 'algosdk';
import { Alert } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { NetworkService } from '@/services/network';
import { NetworkId } from '@/types/network';
import { validateAsaOptIn, submitAsaOptIn } from '@/services/transactions/asa';
import AssetOptInModal from '../AssetOptInModal';

const mockAddress = algosdk.encodeAddress(new Uint8Array(32));
const mockRefreshAllBalances = jest.fn();
jest.mock('@/store', () => ({
  useActiveAccount: () => ({ address: mockAddress }),
  useWalletStore: (
    selector: (state: {
      refreshAllBalances: typeof mockRefreshAllBalances;
    }) => unknown
  ) => selector({ refreshAllBalances: mockRefreshAllBalances }),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({}) },
}));
// The modal searches and opts in on the active network: Algorand here.
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'algorand-mainnet',
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock(
  '@/components/common/KeyboardAwareScrollView',
  () => require('react-native').ScrollView
);
jest.mock('@/components/UnifiedAuthModal', () => ({
  __esModule: true,
  default: ({
    visible,
    onSuccess,
  }: {
    visible: boolean;
    onSuccess: () => void;
  }) =>
    visible
      ? require('react').createElement(require('react-native').Button, {
          title: 'Authenticate',
          onPress: () => onSuccess(),
        })
      : null,
}));
jest.mock('@/services/transactions/asa', () => ({
  validateAsaOptIn: jest.fn(),
  submitAsaOptIn: jest.fn(),
}));
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));

const networkId = NetworkId.ALGORAND_MAINNET;
let service: NetworkService;
let getAssetByID: jest.SpyInstance;

beforeEach(() => {
  mockRefreshAllBalances.mockClear();
  service = NetworkService.getInstance(networkId);
  // Keep real searchAssets/getAssetInfo so both response shapes cross the
  // service boundary, while all node and indexer requests stay mocked.
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue(service);
  getAssetByID = jest.spyOn(service.getAlgodClient(), 'getAssetByID');
  jest.spyOn(service, 'waitForConfirmation').mockResolvedValue({});
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest
    .mocked(validateAsaOptIn)
    .mockResolvedValue({ valid: true, mbrCost: 100000 });
  jest.mocked(submitAsaOptIn).mockResolvedValue('TXID');
});
afterEach(() => jest.restoreAllMocks());

function mockSdkAsset(decimals: number) {
  getAssetByID.mockReturnValue({
    do: async () =>
      new algosdk.modelsv2.Asset({
        index: 31566704n,
        params: new algosdk.modelsv2.AssetParams({
          total: 18446744073709551615n,
          decimals,
          unitName: 'USDC',
          name: 'USD Coin',
          creator: mockAddress,
        }),
      }),
  });
}

async function search(query: string) {
  const view = await render(
    <AssetOptInModal visible onClose={jest.fn()} onSuccess={jest.fn()} />
  );
  await fireEvent.changeText(
    view.getByPlaceholderText('Enter Asset ID or name'),
    query
  );
  await fireEvent.press(view.getByRole('button', { name: 'Search assets' }));
  return view;
}

it.each([
  [4, '1844674407370955.1615'],
  [0, '18446744073709551615'],
] as const)(
  'renders an ID lookup with %i decimals and passes numeric IDs',
  async (decimals, total) => {
    mockSdkAsset(decimals);
    const view = await search('31566704');
    expect(getAssetByID).toHaveBeenCalledWith(31566704);
    await fireEvent.press(view.getByText('USD Coin'));
    expect(view.getByText(total)).toBeTruthy();
    expect(view.getByText(String(decimals))).toBeTruthy();
    expect(validateAsaOptIn).toHaveBeenCalledWith(
      mockAddress,
      31566704,
      networkId
    );
    expect(view.getByText('USDC')).toBeTruthy();
    await fireEvent.press(view.getByRole('button', { name: 'Opt In' }));
    await fireEvent.press(view.getByText('Authenticate'));
    expect(submitAsaOptIn).toHaveBeenCalledWith(
      31566704,
      mockAddress,
      networkId,
      undefined
    );
  }
);

it('renders the indexer unit name in the result and selected asset', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    text: async () =>
      JSON.stringify({
        assets: [
          {
            index: 302190,
            params: {
              total: 10000000000,
              decimals: 6,
              'unit-name': 'aUSDC',
              name: 'Wrapped USDC',
              creator: mockAddress,
            },
          },
        ],
      }),
  } as Response);
  const view = await search('Wrapped USDC');
  expect(view.getByText('aUSDC')).toBeTruthy();
  await fireEvent.press(view.getByText('Wrapped USDC'));
  expect(view.getByText('aUSDC')).toBeTruthy();
  expect(view.getByText('10000')).toBeTruthy();
  expect(validateAsaOptIn).toHaveBeenCalledWith(mockAddress, 302190, networkId);
});

it('detects an existing bigint holding after selecting an ID lookup', async () => {
  mockSdkAsset(0);
  const realValidate = jest.requireActual<
    typeof import('@/services/transactions/asa')
  >('@/services/transactions/asa').validateAsaOptIn;
  jest.mocked(validateAsaOptIn).mockImplementation(realValidate);
  jest.spyOn(service.getAlgodClient(), 'accountInformation').mockReturnValue({
    do: async () => ({
      amount: 10000000n,
      minBalance: 100000n,
      assets: [{ assetId: 31566704n, amount: 0n }],
    }),
  } as ReturnType<algosdk.Algodv2['accountInformation']>);
  const view = await search('31566704');
  await fireEvent.press(view.getByText('USD Coin'));
  expect(view.getByText('Already opted into this asset')).toBeTruthy();
  expect(validateAsaOptIn).toHaveBeenCalledWith(
    mockAddress,
    31566704,
    networkId
  );
  expect(await realValidate(mockAddress, 31566704, networkId)).toEqual({
    valid: false,
    error: 'Already opted into this asset',
  });
  expect(view.queryByRole('button', { name: 'Opt In' })).toBeNull();
});

it('has no network picker: it searches and opts in on the active network', async () => {
  mockSdkAsset(0);
  const view = await search('31566704');
  expect(view.queryByText('Network')).toBeNull();
  expect(view.queryByText('Voi Network')).toBeNull();
  expect(view.getByLabelText('Network: Algorand')).toBeTruthy();
  expect(NetworkService.getInstance).toHaveBeenCalledWith(networkId);
  expect(NetworkService.getInstance).not.toHaveBeenCalledWith(
    NetworkId.VOI_MAINNET
  );
  await fireEvent.press(view.getByText('USD Coin'));
  expect(validateAsaOptIn).toHaveBeenCalledWith(
    mockAddress,
    31566704,
    networkId
  );
  await fireEvent.press(view.getByRole('button', { name: 'Opt In' }));
  await fireEvent.press(view.getByText('Authenticate'));
  expect(submitAsaOptIn).toHaveBeenCalledWith(
    31566704,
    mockAddress,
    networkId,
    undefined
  );
  expect(service.waitForConfirmation).toHaveBeenCalledWith('TXID', 4);
  expect(mockRefreshAllBalances).toHaveBeenCalledWith({ force: true });
});

it('shows the asset details and minimum balance lock before authenticating the opt-in', async () => {
  mockSdkAsset(4);
  const view = await search('31566704');
  await fireEvent.press(view.getByText('USD Coin'));
  for (const value of ['USD Coin', '31566704', '1844674407370955.1615', '4']) {
    expect(view.getByText(value)).toBeVisible();
  }
  const lock = view.getByText(
    'Opting in requires 0.1 ALGO to be locked for minimum balance'
  );
  expect(lock).toBeVisible();
  await fireEvent.press(view.getByRole('button', { name: 'Opt In' }));
  expect(view.getByText('Authenticate')).toBeVisible();
  await fireEvent.press(view.getByText('Authenticate'));
  expect(submitAsaOptIn).toHaveBeenCalledWith(
    31566704,
    mockAddress,
    networkId,
    undefined
  );
  expect(lock).toHaveStyle({
    color: lightTheme.colors.warning,
    fontSize: lightTheme.typography.body.fontSize,
  });
});
