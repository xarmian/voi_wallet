import { lightTheme } from '@/constants/themes';
import React from 'react';
import algosdk from 'algosdk';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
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
  mockRefreshAllBalances.mockReset();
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
  jest
    .mocked(submitAsaOptIn)
    .mockResolvedValue({ txId: 'TXID', confirmed: true });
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

async function search(
  query: string,
  { onClose = jest.fn(), onSuccess = jest.fn() } = {}
) {
  const view = await render(
    <AssetOptInModal visible onClose={onClose} onSuccess={onSuccess} />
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
  jest
    .mocked(submitAsaOptIn)
    .mockResolvedValue({ txId: 'TXID', confirmed: false });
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
});

it('an opt-in confirmed on submission is not waited for again', async () => {
  mockSdkAsset(0);
  const view = await search('31566704');
  await fireEvent.press(view.getByText('USD Coin'));
  await fireEvent.press(view.getByRole('button', { name: 'Opt In' }));
  await fireEvent.press(view.getByText('Authenticate'));
  expect(service.waitForConfirmation).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith(
    'Success',
    'Successfully opted into USD Coin'
  );
});

it('says Success without waiting for a balance refresh', async () => {
  mockRefreshAllBalances.mockReturnValue(new Promise(() => {}));
  mockSdkAsset(0);
  const onClose = jest.fn();
  const onSuccess = jest.fn();
  const view = await search('31566704', { onClose, onSuccess });
  await fireEvent.press(view.getByText('USD Coin'));
  await fireEvent.press(view.getByRole('button', { name: 'Opt In' }));
  // Not awaited: fireEvent.press waits for the handler's promise, which would
  // never settle if the handler waited for the refresh.
  await act(async () => void fireEvent.press(view.getByText('Authenticate')));
  expect(onSuccess).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledWith(
    'Success',
    'Successfully opted into USD Coin'
  );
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

describe('a check that settles after its asset is no longer selected', () => {
  const REFUSED = 'Failed to validate opt-in: The network request timed out';
  type Check = Awaited<ReturnType<typeof validateAsaOptIn>>;
  let settleFirst: { resolve: (c: Check) => void; reject: (e: Error) => void };

  beforeEach(() => {
    jest.spyOn(service, 'searchAssets').mockImplementation(async (query) => ({
      assets: [
        {
          assetId: query === 'First' ? 1 : 2,
          name: `${query} Coin`,
          unitName: '',
          total: 1000n,
          decimals: 0,
          creator: mockAddress,
        },
      ],
      nextToken: undefined,
    }));
    jest.mocked(validateAsaOptIn).mockImplementationOnce(
      () =>
        new Promise<Check>((resolve, reject) => {
          settleFirst = { resolve, reject };
        })
    );
  });

  // fireEvent.press waits for the handler's promise, here the pending check.
  const pressPending = (element: Parameters<typeof fireEvent.press>[0]) =>
    act(async () => void fireEvent.press(element));

  const searchFor = async (
    view: Awaited<ReturnType<typeof render>>,
    q: string
  ) => {
    await fireEvent.changeText(
      view.getByPlaceholderText('Enter Asset ID or name'),
      q
    );
    await fireEvent.press(view.getByRole('button', { name: 'Search assets' }));
  };

  it.each([
    ['fails', () => settleFirst.resolve({ valid: false, error: REFUSED })],
    ['throws', () => settleFirst.reject(new Error(REFUSED))],
    [
      'passes with another cost',
      () => settleFirst.resolve({ valid: true, mbrCost: 900000 }),
    ],
  ])('the second asset stays when the first check %s', async (_how, settle) => {
    const view = await search('First');
    await pressPending(view.getByText('First Coin'));
    await searchFor(view, 'Second');
    await fireEvent.press(view.getByText('Second Coin'));
    expect(view.getByRole('button', { name: 'Opt In' })).toBeTruthy();

    await act(async () => settle());
    expect(view.getByText('Second Coin')).toBeTruthy();
    expect(view.getByRole('button', { name: 'Opt In' })).toBeTruthy();
    expect(view.getByText(/^Opting in requires 0\.1 ALGO/)).toBeTruthy();
    expect(view.queryByText(/timed out/)).toBeNull();
  });

  it('a new search is not covered by the old error', async () => {
    const view = await search('First');
    await pressPending(view.getByText('First Coin'));
    await searchFor(view, 'Second');
    await act(async () =>
      settleFirst.resolve({ valid: false, error: REFUSED })
    );
    expect(view.getByText('Second Coin')).toBeTruthy();
    expect(view.queryByText(/timed out/)).toBeNull();
  });

  it('a reopened sheet starts without the old error', async () => {
    const sheet = (visible: boolean) => (
      <AssetOptInModal
        visible={visible}
        onClose={jest.fn()}
        onSuccess={jest.fn()}
      />
    );
    const view = await search('First');
    await pressPending(view.getByText('First Coin'));
    await view.rerender(sheet(false));
    await view.rerender(sheet(true));
    await act(async () =>
      settleFirst.resolve({ valid: false, error: REFUSED })
    );
    expect(view.getByPlaceholderText('Enter Asset ID or name')).toBeTruthy();
    expect(view.queryByText(/timed out/)).toBeNull();
  });
});

it('a failed ticker search says so, not that there is no such asset', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest
    .spyOn(global, 'fetch')
    .mockResolvedValueOnce({
      ok: true,
      text: async () => JSON.stringify({ assets: [] }),
    } as Response)
    .mockResolvedValueOnce({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
      text: async () => '',
    } as Response);
  const view = await search('USDC');
  expect(view.getByText(/^Error searching for assets: /)).toBeTruthy();
  expect(view.queryByText('No assets found')).toBeNull();
});
