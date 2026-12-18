/**
 * The header's account selector has one form: the avatar and the chevron, in
 * a fixed width that never depends on the account's name or address. Screen
 * readers still hear the account's full name.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import AccountSelector, { ACCOUNT_SELECTOR_WIDTH } from '../AccountSelector';

const ADDRESS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// 80 characters, starting with a run no other text in the selector shares.
const LONG_LABEL = `Quarterly Treasury ${'x'.repeat(61)}`;

let mockActiveAccount: { address: string; label?: string } | null = null;

jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActiveAccount,
  useActiveAccountBalance: () => ({ balance: undefined, isLoading: false }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));
jest.mock(
  '../AccountAvatar',
  () =>
    ({ size }: { size: number }) =>
      require('react').createElement(require('react-native').View, {
        testID: 'avatar',
        style: { width: size },
      })
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

// Any text that would show the account: part of its name, either end of its
// address, or the short address's ellipsis.
const showsAccount = new RegExp(
  [
    LONG_LABEL.slice(0, 9),
    ADDRESS.slice(0, 6),
    ADDRESS.slice(-4),
    '\\.\\.\\.',
  ].join('|')
);

beforeEach(() => {
  mockActiveAccount = null;
});

describe('AccountSelector', () => {
  it('shows no name or address for a long-named account and keeps its fixed width', async () => {
    expect(LONG_LABEL).toHaveLength(80);
    mockActiveAccount = { address: ADDRESS, label: LONG_LABEL };
    const view = await render(<AccountSelector onPress={jest.fn()} />);

    expect(view.queryAllByText(showsAccount)).toHaveLength(0);

    const root = view.getByRole('button');
    expect(root.props.accessibilityLabel).toBe(
      `Account selector. Current account: ${LONG_LABEL}`
    );
    expect(root.props.accessibilityHint).toBe('Tap to switch accounts');
    expect(StyleSheet.flatten(root.props.style).width).toBe(
      ACCOUNT_SELECTOR_WIDTH
    );
  });

  it('names an unlabelled account Account 1 to screen readers', async () => {
    mockActiveAccount = { address: ADDRESS };
    const view = await render(<AccountSelector onPress={jest.fn()} />);
    expect(
      view.getByLabelText('Account selector. Current account: Account 1')
    ).toBeTruthy();
    expect(view.queryByText('Account 1')).toBeNull();
  });

  it('keeps the same footprint with no account and shows no text', async () => {
    const view = await render(<AccountSelector onPress={jest.fn()} />);

    expect(view.queryByText(/No Account/i)).toBeNull();

    const root = view.getByLabelText('Account selector. No account');
    expect(StyleSheet.flatten(root.props.style).width).toBe(
      ACCOUNT_SELECTOR_WIDTH
    );
  });

  it.each([
    ['with an account', { address: ADDRESS, label: LONG_LABEL }],
    ['with no account', null],
  ])('has a tap target at least 44 pt tall %s', async (_case, account) => {
    mockActiveAccount = account;
    const view = await render(<AccountSelector onPress={jest.fn()} />);

    const root = view.getByRole('button');
    const { minHeight } = StyleSheet.flatten(root.props.style);
    const slop = root.props.hitSlop ?? {};
    expect(
      (minHeight as number) + (slop.top ?? 0) + (slop.bottom ?? 0)
    ).toBeGreaterThanOrEqual(44);
  });

  it('keeps the enlarged avatar inside the fixed slot', async () => {
    mockActiveAccount = { address: ADDRESS };
    const view = await render(<AccountSelector onPress={jest.fn()} />);
    const width = StyleSheet.flatten(
      view.getByTestId('avatar').props.style
    ).width;
    expect(width / 24).toBeGreaterThanOrEqual(1.15);
    expect(width / 24).toBeLessThanOrEqual(1.25);
    expect(width).toBeLessThan(ACCOUNT_SELECTOR_WIDTH);
  });
});
