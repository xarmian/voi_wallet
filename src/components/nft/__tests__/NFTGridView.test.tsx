import React from 'react';
import { render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import type { NFTToken } from '@/types/nft';
import NFTGridView from '../NFTGridView';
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
