/** An explorer link that can't be opened says so. */
import React from 'react';
import { Alert, Linking } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { PeraAttribution } from '@/components/pera/PeraAttribution';
import ResultCard from '../ResultCard';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useSecureScreen', () => ({
  useSecureScreen: () => {},
  useAppSwitcherProtection: () => {},
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/pera/PeraLogo', () => ({ PeraLogo: () => null }));
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

afterEach(() => jest.restoreAllMocks());

it.each<[string, () => React.ReactElement]>([
  [
    'View in explorer',
    () => (
      <ResultCard
        waiting={0}
        onDismiss={jest.fn()}
        result={
          {
            title: 'Signed',
            tone: 'success',
            signed: {
              networkId: 'voi-mainnet',
              total: 1,
              entries: [{ typeLabel: 'Payment', txId: 'A'.repeat(52) }],
            },
          } as never
        }
      />
    ),
  ],
  [
    'View on Pera Explorer',
    () => <PeraAttribution explorerUrl="https://example.org/asset/1" />,
  ],
])('%s', async (label, element) => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const openURL = jest
    .spyOn(Linking, 'openURL')
    .mockResolvedValueOnce(undefined);
  const view = await render(element());
  await fireEvent.press(view.getByText(label));
  expect(openURL).toHaveBeenCalledTimes(1);
  expect(alert).not.toHaveBeenCalled();

  openURL.mockRejectedValueOnce(new Error('no browser'));
  await fireEvent.press(view.getByText(label));
  expect(alert.mock.calls).toEqual([
    ['Error', 'Unable to open explorer link.'],
  ]);
});
