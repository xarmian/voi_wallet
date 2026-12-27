import React from 'react';
import { Share } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { getNetworkConfig } from '@/services/network/config';
import { verifyFalconRecord } from '@/services/wallet/falconRecordCheck';
import type { AccountBalance } from '@/types/wallet';
import ReceiveScreen from '../ReceiveScreen';

const standard = { id: 'a', address: 'ADDR', type: 'standard' };
const asa = {
  assetId: 7,
  decimals: 2,
  unitName: 'TST',
  name: 'Test Token',
  amount: 0n,
};
const arc200 = {
  assetType: 'arc200',
  assetId: 8,
  contractId: 9,
  decimals: 6,
  unitName: 'ARC',
  amount: 1,
};
let mockAccount = standard;
let mockNetwork = getNetworkConfig('voi-mainnet');
let mockAssetId: number | undefined;
let mockAssets = [asa, arc200];
let mockMissing: Partial<AccountBalance> = {};
let mockLoaded = true;

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('@/hooks/useBalanceAutoRefresh', () => ({
  useBalanceAutoRefresh: jest.fn(),
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useAppMode: () => 'wallet',
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
  useActiveAccountBalance: () => ({
    balance: mockLoaded
      ? {
          address: mockAccount.address,
          amount: 1000000n,
          assets: mockAssets,
          ...mockMissing,
        }
      : undefined,
    isLoading: false,
  }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockNetwork.id,
  useCurrentNetworkConfig: () => mockNetwork,
}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('react-native-qrcode-svg', () => {
  const { Text } = require('react-native');
  return function MockQRCode({ value, ecl }: { value: string; ecl: string }) {
    return (
      <Text testID="qr" accessibilityLabel={ecl}>
        {value}
      </Text>
    );
  };
});
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: { assetId: mockAssetId } }),
  useNavigation: () => ({ goBack: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/account/AddAccountModal', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

beforeEach(() => {
  mockAccount = standard;
  mockNetwork = getNetworkConfig('voi-mainnet');
  mockAssetId = undefined;
  mockAssets = [asa, arc200];
  mockMissing = {};
  mockLoaded = true;
  jest.clearAllMocks();
  jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
});
afterEach(() => jest.restoreAllMocks());

async function openRequest(amount = '25.5') {
  const view = await render(<ReceiveScreen />);
  await fireEvent.press(view.getByText('Request an amount'));
  await fireEvent.changeText(view.getByLabelText('Amount'), amount);
  return view;
}

it('starts with the bare address, address actions and level M QR code', async () => {
  const view = await render(<ReceiveScreen />);
  expect(view.getByTestId('qr')).toHaveTextContent(/^ADDR$/);
  expect(view.getByText('Copy Address')).toBeTruthy();
  expect(view.getByText('Share Address')).toBeTruthy();
  expect(view.queryByLabelText('Amount')).toBeNull();
  expect(view.getByTestId('qr').props.accessibilityLabel).toBe('M');
});

it('names the selected network when sharing the address', async () => {
  mockNetwork = getNetworkConfig('algorand-testnet');
  const view = await render(<ReceiveScreen />);
  await fireEvent.press(view.getByText('Share Address'));
  expect(Share.share).toHaveBeenCalledWith({
    message: 'My wallet address on Algorand Testnet: ADDR',
    title: 'Algorand Testnet Address',
  });
});

it('shows, copies and shares the native request while the address still copies separately', async () => {
  const view = await openRequest();
  const uri = 'voi://ADDR?amount=25500000';
  expect(view.getByTestId('qr').props.children).toBe(uri);
  expect(view.getByText('Requesting 25.5 VOI')).toBeTruthy();
  await fireEvent.press(view.getByText('Copy Link'));
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith(uri);
  await fireEvent.press(view.getByText('Share Link'));
  expect(Share.share).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'Payment request: 25.5 VOI\n' + uri })
  );
  await fireEvent.press(view.getByLabelText('Your address, ADDR'));
  expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('ADDR');
});

it('defaults to a held ASA and uses its decimals even at a zero balance', async () => {
  mockAssetId = asa.assetId;
  const view = await openRequest('001.20');
  expect(view.getByText('Requesting 1.2 TST')).toBeTruthy();
  expect(view.getByTestId('qr').props.children).toBe(
    'voi://ADDR?amount=120&asset=7'
  );
});

it('never requests the native token in place of one the account does not hold', async () => {
  mockAssetId = 77;
  const view = await render(<ReceiveScreen />);
  expect(view.queryByText('Request an amount')).toBeNull();
  expect(
    view.getByText(
      "This account doesn't hold this token, so you can't request an amount of it."
    )
  ).toBeTruthy();
  expect(view.getByTestId('qr')).toHaveTextContent(/^ADDR$/);
});

it('defaults to native without a requested asset and offers only native and held ASAs', async () => {
  const view = await openRequest('1');
  expect(view.getByText('Requesting 1 VOI')).toBeTruthy();
  await fireEvent.press(view.getByLabelText(/VOI.*change token/i));
  expect(view.getAllByRole('radio')).toHaveLength(2);
  expect(view.queryByLabelText(/ARC/)).toBeNull();
  await fireEvent.press(view.getByRole('radio', { name: /TST/ }));
  expect(view.getByLabelText(/TST.*change token/i)).toBeTruthy();
  await fireEvent.changeText(view.getByLabelText('Amount'), '1.25');
  expect(view.getByTestId('qr').props.children).toBe(
    'voi://ADDR?amount=125&asset=7'
  );
});

it.each<[string, Partial<AccountBalance>, boolean]>([
  ['the tokens could not be loaded', { tokensUnavailable: true }, true],
  ['assets are still loading', { unresolvedAssets: 1 }, true],
  ['the balance is not loaded', {}, false],
])(
  'never requests the native token in place of another one when %s',
  async (_name, missing, loaded) => {
    mockAssetId = 77;
    mockMissing = missing;
    mockLoaded = loaded;
    const view = await render(<ReceiveScreen />);
    expect(view.queryByText('Request an amount')).toBeNull();
    expect(
      view.getByText(
        "This token isn't loaded right now, so you can't request an amount of it."
      )
    ).toBeTruthy();
    expect(view.getByTestId('qr')).toHaveTextContent(/^ADDR$/);
  }
);

it('still requests a loaded token, and the native one, while others are missing', async () => {
  mockMissing = { tokensUnavailable: true };
  mockAssetId = asa.assetId;
  const view = await openRequest('1');
  expect(view.getByText('Requesting 1 TST')).toBeTruthy();
  await view.unmount();
  mockAssetId = undefined;
  const native = await openRequest('1');
  expect(native.getByText('Requesting 1 VOI')).toBeTruthy();
});

it.each([arc200.assetId, arc200.contractId])(
  'keeps ARC-200 route %i address-only',
  async (id) => {
    mockAssetId = id;
    const view = await render(<ReceiveScreen />);
    expect(view.queryByText('Request an amount')).toBeNull();
    expect(view.getByTestId('qr').props.children).toBe('ADDR');
    expect(
      view.getByText(
        'Payment requests work for the native token and standard assets.'
      )
    ).toBeTruthy();
  }
);

it('explains why a custom network is address-only', async () => {
  mockNetwork = {
    ...mockNetwork,
    id: 'custom',
    kind: 'custom',
    uriSchemes: [],
    uriAliases: [],
  };
  const view = await render(<ReceiveScreen />);
  expect(view.queryByText('Request an amount')).toBeNull();
  expect(view.getByTestId('qr').props.children).toBe('ADDR');
  expect(
    view.getByText("Payment requests aren't available on this network.")
  ).toBeTruthy();
});

it('shows the precision error and keeps address actions for an invalid amount', async () => {
  const view = await openRequest('1.1234567');
  expect(view.getByText('Use at most 6 decimal places.')).toBeTruthy();
  expect(view.getByTestId('qr').props.children).toBe('ADDR');
  expect(view.getByText('Copy Address')).toBeTruthy();
  expect(view.getByText('Share Address')).toBeTruthy();
});

it('validates optional fields, shares the label and encoded note, and clears the request', async () => {
  const view = await openRequest('0');
  expect(view.getByTestId('qr').props.children).toBe('ADDR');
  await fireEvent.changeText(view.getByLabelText('Amount'), '.5');
  await fireEvent.changeText(view.getByLabelText('Label'), 'Lunch');
  await fireEvent.changeText(view.getByLabelText('Note'), '50%');
  expect(view.getByText("A % sign can't be used here.")).toBeTruthy();
  expect(view.getByTestId('qr').props.children).toBe('ADDR');
  await fireEvent.changeText(view.getByLabelText('Note'), 'A+B');
  const uri = 'voi://ADDR?amount=500000&label=Lunch&note=A%2BB';
  expect(view.getByTestId('qr').props.children).toBe(uri);
  await fireEvent.press(view.getByText('Share Link'));
  expect(Share.share).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'Lunch: 0.5 VOI\n' + uri })
  );
  await fireEvent.press(view.getByText('Clear request'));
  expect(view.getByTestId('qr').props.children).toBe('ADDR');
  expect(view.getByText('Request an amount')).toBeTruthy();
});

it.each(['account', 'network'])(
  'clears the fields and token when switching %s',
  async (change) => {
    const view = await openRequest();
    await fireEvent.press(view.getByLabelText(/VOI.*change token/i));
    await fireEvent.press(view.getByRole('radio', { name: /TST/ }));
    await fireEvent.changeText(view.getByLabelText('Amount'), '3');
    await fireEvent.changeText(view.getByLabelText('Label'), 'Lunch');
    await fireEvent.changeText(view.getByLabelText('Note'), 'Thanks');
    expect(view.getByText('Requesting 3 TST')).toBeTruthy();
    if (change === 'account')
      mockAccount = { ...standard, id: 'b', address: 'OTHER' };
    else mockNetwork = getNetworkConfig('algorand-testnet');
    await view.rerender(<ReceiveScreen />);
    expect(view.getByTestId('qr').props.children).toBe(mockAccount.address);
    await fireEvent.press(view.getByText('Request an amount'));
    for (const field of ['Amount', 'Label', 'Note']) {
      expect(view.getByLabelText(field).props.value).toBe('');
    }
    await fireEvent.changeText(view.getByLabelText('Amount'), '1');
    expect(view.getByTestId('qr').props.children).toBe(
      change === 'account'
        ? 'voi://OTHER?amount=1000000'
        : 'algorand://net:algorand-testnet/ADDR?amount=1000000'
    );
  }
);

it('hides all request controls when the Falcon gate blocks the address', async () => {
  const view = await openRequest();
  mockAccount = { id: 'pq', address: 'PQ', type: 'falcon' };
  jest.mocked(verifyFalconRecord).mockResolvedValue('mismatch');
  await view.rerender(<ReceiveScreen />);
  expect(view.queryByTestId('qr')).toBeNull();
  expect(view.queryByText(/Request|Link/i)).toBeNull();
  expect(view.queryByLabelText('Amount')).toBeNull();
});

it('does not transfer a request to another token if the holding disappears', async () => {
  mockAssetId = asa.assetId;
  const view = await openRequest('1');
  expect(view.getByText('Requesting 1 TST')).toBeTruthy();
  mockAssets = [arc200];
  await view.rerender(<ReceiveScreen />);
  expect(view.getByTestId('qr').props.children).toBe('ADDR');
  expect(view.getByText('Copy Address')).toBeTruthy();
});

it('shares one summary line even when a label contains a line break', async () => {
  const view = await openRequest('1');
  await fireEvent.changeText(view.getByLabelText('Label'), 'Lunch\nMonday');
  await fireEvent.press(view.getByText('Share Link'));
  expect(Share.share).toHaveBeenCalledWith(
    expect.objectContaining({
      message:
        'Lunch Monday: 1 VOI\nvoi://ADDR?amount=1000000&label=Lunch%0AMonday',
    })
  );
});
