import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { wordFitMultiplier } from '@/hooks/useEnlargedText';
import { AccountMetadata, AccountType } from '@/types/wallet';
import AccountListItem from '../AccountListItem';

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 375,
    height: 812,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('../AccountAvatar', () => () => null);
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: { accounts: [] } }),
  useRekeyState: () => ({ status: 'loading' }),
  useAccountBalance: () => ({}),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'test',
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));

const label = 'Neighborhood association board';
const account = {
  id: 'a',
  address: 'ABCDEF1234567890',
  label,
  type: AccountType.WATCH,
} as AccountMetadata;
const row = () => (
  <AccountListItem
    account={account}
    isActive={false}
    onSelect={jest.fn()}
    balance="123,456.78"
  />
);

it('keeps the balance beside the account at default size', async () => {
  mockFontScale = 1;
  const view = await render(row());
  const name = view.getByText(label);
  const address = view.getByText('ABCDEF...7890');
  const balance = view.getByText('123,456.78 VOI').parent!.parent!;
  const content = address.parent!.parent!;
  expect(balance.parent).toBe(content);
  expect(StyleSheet.flatten(content.props.style)).toEqual({
    flexDirection: 'row',
    alignItems: 'center',
  });
  expect(StyleSheet.flatten(balance.props.style)).toEqual({
    alignItems: 'flex-end',
  });
  expect(StyleSheet.flatten(name.parent!.props.style)).toEqual({
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: lightTheme.spacing.xs,
  });
  expect(name).toHaveStyle({ flex: 1 });
  expect(name.props.numberOfLines).toBe(1);
  expect(name.props.maxFontSizeMultiplier).toBeUndefined();
  expect(address.props.numberOfLines).toBe(1);
  expect(address.props.adjustsFontSizeToFit).toBeUndefined();
});

it('puts the balance below the full name and address when enlarged', async () => {
  mockFontScale = 3.1;
  const view = await render(row());
  const name = view.getByText(label);
  const address = view.getByText('ABCDEF...7890');
  const balance = view.getByText('123,456.78 VOI');
  const content = address.parent!.parent!;
  const balanceColumn = balance.parent!.parent!;
  expect(balanceColumn.parent).toBe(content);
  expect(content.children.indexOf(balanceColumn)).toBeGreaterThan(
    content.children.indexOf(address.parent!)
  );
  expect(content).toHaveStyle({ flexWrap: 'wrap' });
  expect(balanceColumn).toHaveStyle({ width: '100%' });
  expect(name.parent).toHaveStyle({ flexDirection: 'column' });
  expect(name).toHaveStyle({ flex: 0 });
  expect(address.props.numberOfLines).toBe(1);
  expect(address.props.adjustsFontSizeToFit).toBe(true);
  expect(balance.props.adjustsFontSizeToFit).toBe(true);

  const width = 251;
  await fireEvent(name.parent!, 'layout', {
    nativeEvent: { layout: { width } },
  });
  expect(name.props.numberOfLines).toBeUndefined();
  expect(name.props.maxFontSizeMultiplier).toBe(
    wordFitMultiplier(label, 16, width)
  );
});
