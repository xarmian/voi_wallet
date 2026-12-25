import React from 'react';
import { Alert, Share, StyleSheet } from 'react-native';
import { render, fireEvent } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { lightTheme } from '@/constants/themes';
import NFTDetailScreen from '../NFTDetailScreen';

jest.mock(
  '@/components/common/UniversalHeader',
  () =>
    ({ rightAction }: { rightAction?: React.ReactNode }) =>
      rightAction ?? null
);
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => {}),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
  useRoute: () => ({
    params: {
      nft: {
        contractId: 42,
        tokenId: '0007',
        mintRound: 1,
        owner: 'owner',
        metadata: {},
      },
    },
  }),
}));
jest.mock('@/services/nft', () => ({
  NFTService: {
    formatProperties: () => [],
    hasValidImage: () => false,
    getDisplayName: () => 'Ocean',
    getContractIdentifier: () => '42:0007',
  },
}));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: React.PropsWithChildren) => children,
}));
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each([
  ['Contract ID', '42', 'Copy contract ID 42'],
  ['Token ID', '0007', 'Copy token ID 0007'],
])(
  'copies the exact %s from the information card',
  async (label, value, name) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await render(<NFTDetailScreen />);
    expect(view.getByText(label + ':')).toBeTruthy();
    const button = view.getByRole('button', { name });
    await fireEvent.press(button);
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(value);
    expect(alert).toHaveBeenCalledWith(
      'Copied!',
      label + ' copied to clipboard'
    );
    expect(
      view.container.queryAll(
        (node) =>
          StyleSheet.flatten(node.props.style)?.backgroundColor ===
          lightTheme.glassLevels[2].fill
      ).length
    ).toBeGreaterThanOrEqual(2);
  }
);

it('says when sharing failed, but not when the sheet was closed', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const share = jest.spyOn(Share, 'share').mockResolvedValueOnce({
    action: Share.dismissedAction,
    activityType: undefined,
  });
  const view = await render(<NFTDetailScreen />);
  await fireEvent.press(view.getByLabelText('Share this NFT'));
  expect(share).toHaveBeenCalledTimes(1);
  expect(alert).not.toHaveBeenCalled();

  share.mockRejectedValueOnce(new Error('no sheet'));
  await fireEvent.press(view.getByLabelText('Share this NFT'));
  expect(alert.mock.calls).toEqual([['Error', 'Failed to share NFT']]);
});
