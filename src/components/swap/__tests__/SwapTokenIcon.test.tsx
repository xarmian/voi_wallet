import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import type { SwapToken } from '@/services/swap/types';
import { NetworkId } from '@/types/network';
import { SwapTokenIcon } from '../SwapTokenIcon';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return { Image: (props: object) => <View {...props} testID="image" /> };
});

const LOGO = 'https://example.com/logo.png';
const OTHER = 'https://example.com/other.png';

const token = (fields: Partial<SwapToken> = {}): SwapToken => ({
  id: 7,
  symbol: 'TOK',
  name: 'Token',
  decimals: 6,
  logoUrl: LOGO,
  ...fields,
});

const icon = (
  props: Partial<React.ComponentProps<typeof SwapTokenIcon>> = {}
) => (
  <SwapTokenIcon
    token={token()}
    networkId={NetworkId.VOI_MAINNET}
    size={24}
    {...props}
  />
);

it('shows the image of a link that works', async () => {
  const view = await render(icon());
  expect(view.getByTestId('image').props.source).toEqual({ uri: LOGO });
  expect(view.queryByText('T')).toBeNull();
});

it('shows the letter when the link fails', async () => {
  const view = await render(icon());
  await fireEvent(view.getByTestId('image'), 'error');
  expect(view.queryByTestId('image')).toBeNull();
  expect(view.getByText('T')).toBeTruthy();

  // The same dead link in a new token object is not tried again.
  await view.rerender(icon({ token: token() }));
  expect(view.getByText('T')).toBeTruthy();
});

it('tries a new link after a failure', async () => {
  const view = await render(icon());
  await fireEvent(view.getByTestId('image'), 'error');
  await view.rerender(icon({ token: token({ logoUrl: OTHER }) }));
  expect(view.getByTestId('image').props.source).toEqual({ uri: OTHER });
  expect(view.queryByText('T')).toBeNull();

  // The first link gets another try when it comes back.
  await view.rerender(icon());
  expect(view.getByTestId('image').props.source).toEqual({ uri: LOGO });
});

it("prefers the given logo over the token's own", async () => {
  const view = await render(icon({ logoUrl: OTHER }));
  expect(view.getByTestId('image').props.source).toEqual({ uri: OTHER });
});

it('shows the letter when the given logo fails', async () => {
  const view = await render(icon({ logoUrl: OTHER }));
  await fireEvent(view.getByTestId('image'), 'error');
  expect(view.queryByTestId('image')).toBeNull();
  expect(view.getByText('T')).toBeTruthy();
});

it("shows the native token's bundled image, whatever its link", async () => {
  const view = await render(icon({ token: token({ id: 0 }) }));
  expect(view.getByTestId('image').props.source).toEqual(
    require('../../../../assets/voi-token.png')
  );
});

it.each<[string, SwapToken | undefined]>([
  ['a missing token', undefined],
  ['a token without a symbol', token({ symbol: '', logoUrl: undefined })],
])('shows the fallback letter for %s', async (_, missing) => {
  const view = await render(icon({ token: missing, fallbackSymbol: 'FBK' }));
  expect(view.queryByTestId('image')).toBeNull();
  expect(view.getByText('F')).toBeTruthy();
});

it('shows an empty circle when there is no letter', async () => {
  const view = await render(icon({ token: undefined }));
  expect(view.queryByTestId('image')).toBeNull();
  expect(view.queryByText(/./)).toBeNull();
});

it('sizes the circle and the letter', async () => {
  const noLogo = token({ logoUrl: undefined });
  const view = await render(icon({ token: noLogo, size: 40, fontSize: 18 }));
  expect(StyleSheet.flatten(view.getByText('T').parent?.props.style)).toEqual(
    expect.objectContaining({ width: 40, height: 40, borderRadius: 20 })
  );
  const letter = () => StyleSheet.flatten(view.getByText('T').props.style);
  expect(letter().fontSize).toBe(18);

  await view.rerender(icon({ token: noLogo }));
  expect(letter().fontSize).toBe(lightTheme.typography.body.fontSize);
});
