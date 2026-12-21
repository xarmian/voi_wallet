import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { __resetPeraAssetMetadataForTests } from '@/services/assetMetadata/pera';
import { NetworkId } from '@/types/network';
import type { AssetBalance, TransactionInfo } from '@/types/wallet';
import { fetchBuffered } from '@/utils/fetchBuffered';
import TransactionListItem from '../TransactionListItem';

let mockNetwork: NetworkId = NetworkId.ALGORAND_MAINNET;
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig(mockNetwork),
}));
jest.mock('@/components/common/Ionicons', () => {
  const { View } = require('react-native');
  return {
    Ionicons: ({ name }: { name: string }) => <View testID={`icon-${name}`} />,
  };
});
jest.mock('@/components/common/NativeTokenIcon', () => () => null);
jest.mock('../TransactionAddressDisplay', () => () => null);
jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return {
    Image: ({
      source,
      onError,
    }: {
      source: { uri: string };
      onError: () => void;
    }) => <View testID={source.uri} onError={onError} />,
  };
});
jest.mock('@/utils/fetchBuffered');

const LOGO = 'https://example.com/logo.png';
const OWN = 'https://example.com/own.png';
const ASA_PLACEHOLDER = 'icon-diamond';

const transfer: TransactionInfo = {
  id: 'tx',
  type: 'asset-transfer',
  from: 'OTHER',
  to: 'ME',
  amount: 5n,
  fee: 1000,
  timestamp: 1_700_000_000_000,
  assetId: 7,
};
const holding: AssetBalance = {
  assetId: 7,
  amount: 100n,
  decimals: 0,
  assetType: 'asa',
};

const row = (
  props: Partial<React.ComponentProps<typeof TransactionListItem>> = {}
) => (
  <TransactionListItem
    transaction={transfer}
    activeAccountAddress="ME"
    onPress={() => {}}
    {...props}
  />
);
const renderRow = async (props?: Parameters<typeof row>[0]) => {
  const view = await render(row(props));
  await act(async () => {});
  return view;
};

beforeEach(() => {
  mockNetwork = NetworkId.ALGORAND_MAINNET;
  __resetPeraAssetMetadataForTests();
  jest.mocked(fetchBuffered).mockResolvedValue({
    ok: true,
    status: 200,
    statusText: '',
    json: async () => ({
      asset_id: 7,
      verification_tier: 'verified',
      logo: LOGO,
    }),
  });
});

it.each([
  ['held', [holding]],
  ['not held', []],
])("shows Pera's logo for an Algorand asset that is %s", async (_, assets) => {
  const view = await renderRow({ assets });
  expect(view.getByTestId(LOGO)).toBeTruthy();
  expect(view.queryByTestId(ASA_PLACEHOLDER)).toBeNull();
});

it("shows a Voi holding's own image without a request", async () => {
  mockNetwork = NetworkId.VOI_MAINNET;
  const view = await renderRow({ assets: [{ ...holding, imageUrl: OWN }] });
  expect(view.getByTestId(OWN)).toBeTruthy();
  expect(fetchBuffered).not.toHaveBeenCalled();
});

it.each<[string, TransactionInfo]>([
  [
    'an ARC-200 transfer',
    { ...transfer, type: 'arc200-transfer', isArc200: true, contractId: 7 },
  ],
  ['a payment', { ...transfer, type: 'payment', assetId: undefined }],
])('makes no request for %s', async (_, transaction) => {
  const view = await renderRow({ transaction });
  expect(view.queryByTestId(ASA_PLACEHOLDER)).toBeNull();
  expect(fetchBuffered).not.toHaveBeenCalled();
});

it("keeps an ARC-200 token's metadata image as it is", async () => {
  mockNetwork = NetworkId.VOI_MAINNET;
  const view = await renderRow({
    transaction: {
      ...transfer,
      type: 'arc200-transfer',
      isArc200: true,
      contractId: 7,
    },
    tokenMetadata: { decimals: 0, symbol: 'ARC', imageUrl: OWN } as never,
  });
  expect(view.getByTestId(OWN)).toBeTruthy();
});

it('shows the placeholder when the logo fails to load, until the URL changes', async () => {
  const view = await renderRow({ assets: [holding] });
  await fireEvent(view.getByTestId(LOGO), 'error');
  expect(view.queryByTestId(LOGO)).toBeNull();
  expect(view.getByTestId(ASA_PLACEHOLDER)).toBeTruthy();

  await view.rerender(row({ assets: [{ ...holding, imageUrl: OWN }] }));
  expect(view.getByTestId(OWN)).toBeTruthy();
  expect(view.queryByTestId(ASA_PLACEHOLDER)).toBeNull();
});
