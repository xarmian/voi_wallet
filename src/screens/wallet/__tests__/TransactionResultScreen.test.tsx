import React from 'react';
import { Alert, Linking, StyleSheet } from 'react-native';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { copyToClipboard } from '@/utils/clipboard';
import { getTransactionUrl } from '@/utils/blockExplorer';
import { NetworkId } from '@/types/network';
import TransactionResultScreen from '../TransactionResultScreen';

const mockReset = jest.fn();
let mockParams: object;
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({ reset: mockReset }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: require('react-native').View,
}));
jest.mock('@expo/vector-icons', () => ({
  Ionicons: ({ name }: { name: string }) => {
    const { View } = require('react-native');
    return <View testID={name} />;
  },
}));
jest.mock('@/store/walletStore', () => ({}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('@/utils/clipboard', () => ({ copyToClipboard: jest.fn() }));
jest.mock('@/utils/haptics', () => ({
  hapticNotify: jest.fn(),
  hapticImpact: jest.fn(),
}));
jest.mock('@/utils/blockExplorer', () => ({
  getTransactionUrl: jest.fn(() => 'https://example.com/tx'),
}));
jest.mock('@/services/network/config', () => ({
  ...jest.requireActual('@/services/network/config'),
  hasExplorer: () => true,
}));

const sent = {
  isSuccess: true,
  recipient: 'recipient',
  amount: '5',
  assetSymbol: 'VOI',
  fee: 1000,
  transactionId: 'ABCDEFGH12345678IJKLMNOP',
};
afterEach(() => jest.restoreAllMocks());

it('labels the fee of a send on Algorand in ALGO', async () => {
  mockParams = {
    ...sent,
    assetSymbol: 'ALGO',
    networkId: NetworkId.ALGORAND_MAINNET,
  };
  const view = await render(<TransactionResultScreen />);
  expect(view.getByText('0.001000 ALGO')).toBeTruthy();
});

it.each([
  [
    sent,
    'Transaction Sent!',
    'Your transaction has been submitted to the network and will be confirmed shortly.',
    true,
  ],
  [
    { ...sent, confirmed: false },
    'Transaction Pending',
    'Submitted — waiting for confirmation. It may still confirm; check your history.',
    false,
  ],
  [
    { ...sent, isSuccess: false },
    'Transaction Failed',
    'An error occurred while processing your transaction.',
    false,
  ],
] as const)(
  'keeps the status and shows the scene only for sent transactions: %o',
  async (params, title, message, showScene) => {
    mockParams = params;
    const view = await render(<TransactionResultScreen />);
    expect(view.getByText(title)).toBeTruthy();
    expect(view.getByText(message)).toBeTruthy();
    expect(view.getByText('Transaction Details')).toBeTruthy();
    const scene = view.queryByTestId('sail-scene', {
      includeHiddenElements: true,
    });
    expect(scene !== null).toBe(showScene);
  }
);

it('keeps the glass status ring free of elevation', async () => {
  mockParams = sent;
  const view = await render(<TransactionResultScreen />);
  const ring = view.getByTestId('checkmark').parent!.parent!;
  expect(StyleSheet.flatten(ring.props.style)).not.toHaveProperty('elevation');
});

it('keeps the sail scene decorative and preserves copy, explorer and home actions', async () => {
  mockParams = sent;
  jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const view = await render(<TransactionResultScreen />);
  expect(
    view.getByTestId('sail-scene', { includeHiddenElements: true }).props
  ).toMatchObject({
    pointerEvents: 'none',
    accessible: false,
    accessibilityElementsHidden: true,
    importantForAccessibility: 'no-hide-descendants',
  });
  await fireEvent.press(view.getByText('ABCDEFGH...IJKLMNOP'));
  expect(copyToClipboard).toHaveBeenCalledWith(
    sent.transactionId,
    'Transaction ID copied to clipboard'
  );
  await fireEvent.press(view.getByText('View in Block Explorer'));
  expect(getTransactionUrl).toHaveBeenCalledWith(sent.transactionId, undefined);
  await waitFor(() =>
    expect(Linking.openURL).toHaveBeenCalledWith('https://example.com/tx')
  );
  await fireEvent.press(view.getByText('Back to Home'));
  expect(mockReset).toHaveBeenCalledWith({
    index: 0,
    routes: [{ name: 'HomeMain' }],
  });
});

it('says when the explorer could not be opened', async () => {
  mockParams = sent;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(Linking, 'canOpenURL').mockResolvedValue(false);
  jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
  const view = await render(<TransactionResultScreen />);
  await fireEvent.press(view.getByText('View in Block Explorer'));
  await waitFor(() =>
    expect(alert.mock.calls).toEqual([
      ['Error', 'Unable to open explorer link.'],
    ])
  );
});
