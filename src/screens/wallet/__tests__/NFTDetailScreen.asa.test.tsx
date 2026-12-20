import React from 'react';
import { Linking } from 'react-native';
import { render, act, fireEvent } from '@testing-library/react-native';
import NFTDetailScreen from '../NFTDetailScreen';

jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
const mockNote = jest.fn();
jest.mock('@/services/nft', () => ({
  NFTService: {
    fetchAsaNoteMetadata: (nft: unknown) => mockNote(nft),
    getDisplayName: () => 'Ocean',
    formatProperties: () => [],
    hasValidImage: () => false,
  },
}));
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: { nft: mockToken } }),
  useNavigation: () => ({}),
}));
const token = (assetId: number) => ({
  networkId: 'algorand-mainnet',
  contractId: assetId,
  tokenId: String(assetId),
  mintRound: 0,
  owner: 'owner',
  metadata: { name: 'Ocean' },
  asa: { assetId, source: 'chain', standards: [] as string[], unitName: 'SEA' },
});
let mockToken = token(2004);
beforeEach(() => {
  mockToken = token(2004);
  mockNote.mockReset().mockResolvedValue(null);
});
afterEach(() => {
  jest.restoreAllMocks();
});
it('shows Asset ID and Unit Name in place of Contract, Token and Mint Round', async () => {
  const view = await render(<NFTDetailScreen />);
  for (const label of ['Asset ID:', 'Unit Name:', 'SEA', 'Owner:'])
    expect(view.getByText(label)).toBeTruthy();
  expect(view.getByRole('button', { name: 'Copy asset ID 2004' })).toBeTruthy();
  for (const label of ['Contract ID:', 'Token ID:', 'Mint Round:'])
    expect(view.queryByText(label)).toBeNull();
});
it('loads an ARC-69 description once and ignores a result for another asset', async () => {
  let finish!: (result: object) => void;
  mockNote
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    )
    .mockResolvedValue({ description: 'Season 2' });
  const view = await render(<NFTDetailScreen />);
  await view.rerender(<NFTDetailScreen />);
  expect(mockNote).toHaveBeenCalledTimes(1);
  mockToken = token(2005);
  await view.rerender(<NFTDetailScreen />);
  await act(async () => finish({ description: 'Old' }));
  expect(view.queryByText('Old')).toBeNull();
  expect(view.getByText('Season 2')).toBeTruthy();
  expect(mockNote).toHaveBeenCalledTimes(2);
});
it('links to Pera Explorer for Pera data', async () => {
  mockToken.asa.source = 'pera';
  mockToken.asa.standards = ['arc3'];
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const view = await render(<NFTDetailScreen />);
  expect(view.getByText('Data provided by Pera')).toBeTruthy();
  await fireEvent.press(view.getByText('View on Pera Explorer'));
  expect(open).toHaveBeenCalledWith(
    'https://explorer.perawallet.app/asset/2004'
  );
  expect(mockNote).not.toHaveBeenCalled();
});
