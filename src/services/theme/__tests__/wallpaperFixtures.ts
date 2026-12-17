import { lightTheme } from '@/constants/themes';

export const nftData = {
  contractId: 12,
  tokenId: '7',
  imageUrl: 'https://example.test/art.png',
};
export const pick = {
  nftData,
  timestamp: 1700000000000,
  preferredMode: 'light',
  backgroundImageEnabled: true,
} as const;
const colors = { primary: '#663399', secondary: '#774455', accent: '#ff3344' };
export const legacy = {
  ...pick,
  extractedColors: {
    ...colors,
    background: '#eeeeee',
    dominant: '#663399',
    vibrant: '#ff3344',
    isDark: false,
  },
  theme: {
    ...lightTheme,
    colors: { ...lightTheme.colors, ...colors },
    backgroundImageUrl: nftData.imageUrl,
  },
  palettes: ['Vibrant', 'Muted', 'Classic'].map((name) => ({
    name,
    ...colors,
  })),
  selectedPaletteIndex: 2,
};

export const key = '@voi_wallet_nft_theme';
