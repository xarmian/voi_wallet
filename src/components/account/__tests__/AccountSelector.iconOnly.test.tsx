/**
 * The header's account selector in its icon form shows the avatar and the
 * chevron only (no name, no address stub) and still names the account to
 * screen readers. Its full form shows the name and the whole short address.
 */
import React from 'react';
import { render } from '@testing-library/react-native';
import AccountSelector from '../AccountSelector';

const ADDRESS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ';

jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({
    address: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    label: 'Main',
  }),
  useActiveAccountBalance: () => ({ balance: undefined, isLoading: false }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));
jest.mock('../AccountAvatar', () => () => null);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

const shortAddress = `${ADDRESS.slice(0, 6)}...${ADDRESS.slice(-4)}`;

it('the full form shows the name and the whole short address', async () => {
  const view = await render(<AccountSelector onPress={jest.fn()} compact />);
  expect(view.getByText('Main')).toBeTruthy();
  expect(view.getByText(shortAddress)).toBeTruthy();
});

it('the icon form shows no name or address and keeps the label', async () => {
  const view = await render(
    <AccountSelector onPress={jest.fn()} compact iconOnly />
  );
  expect(view.queryByText('Main')).toBeNull();
  expect(view.queryByText(shortAddress)).toBeNull();
  expect(
    view.getByLabelText('Account selector. Current account: Main')
  ).toBeTruthy();
});
