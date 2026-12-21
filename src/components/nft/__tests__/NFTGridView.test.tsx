import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import type { NFTToken } from '@/types/nft';

// Set the tablet width before loading the grid to catch module-level sizing.
const originalWindow = Dimensions.get('window');
Dimensions.set({ window: { ...originalWindow, width: 1032 } });
const NFTGridView = require('../NFTGridView').default;
afterAll(() => Dimensions.set({ window: originalWindow }));

jest.mock('@/services/asaNft', () => ({}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('expo-image', () => ({
  Image: ({ source }: { source: { uri: string } }) => {
    const { Text } = require('react-native');
    return <Text>{source.uri}</Text>;
  },
}));
it('shows the thumbnail in the grid when there is one', async () => {
  const token = {
    contractId: 1,
    tokenId: '1',
    metadata: { name: 'Ocean' },
    imageUrl: 'https://art/image',
    thumbnailUrl: 'https://art/thumb',
  } as NFTToken;
  const view = await render(
    <NFTGridView nfts={[token]} theme={lightTheme} onNFTPress={jest.fn()} />
  );
  expect(view.getByText('https://art/thumb')).toBeTruthy();
});

it('sizes two tiles to the content column as the window changes', async () => {
  const token = {
    contractId: 1,
    tokenId: '1',
    metadata: { name: 'Ocean' },
    imageUrl: 'https://art/image',
  } as NFTToken;
  const view = await render(
    <NFTGridView nfts={[token]} theme={lightTheme} onNFTPress={jest.fn()} />
  );
  const tileWidth = () => {
    const imageBox = view.getByText('https://art/image').parent!;
    const tile = imageBox.parent!.parent!;
    return StyleSheet.flatten(tile.props.style).width;
  };
  expect(tileWidth()).toBe((640 - 60) / 2);
  await act(async () => {
    Dimensions.set({ window: { ...originalWindow, width: 390 } });
  });
  expect(tileWidth()).toBe((390 - 60) / 2);
});
