/**
 * TASK-188: a failed owner-balance lookup must render as unknown, not as zero.
 *
 * The row previously derived its badge from `isClaimable` alone, and the store
 * fed it a fabricated '0' balance whenever the lookup failed — so a transient
 * network error told the user, in red, that a claimable token was
 * "Insufficient". The unknown case now has its own presentation.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';

import ClaimableTokenItem from '../ClaimableTokenItem';
import { lightTheme, darkTheme } from '@/constants/themes';
import type { ClaimableItem } from '@/types/claimable';

// Which theme the component renders against, switchable per test.
let mockUseDarkTheme = false;

jest.mock('expo-image', () => ({ Image: () => null }));

jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: () => null,
  }),
  { virtual: true }
);

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => {
    const themes = require('@/constants/themes');
    return { theme: mockUseDarkTheme ? themes.darkTheme : themes.lightTheme };
  },
}));

// The amount follows the number format saved in the wallet settings.
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({ wallet: null }) },
}));

const baseItem: ClaimableItem = {
  id: '1_OWNER',
  contractId: 1,
  tokenName: 'Test Token',
  tokenSymbol: 'TT',
  tokenDecimals: 0,
  tokenVerified: false,
  owner: 'OWNEROWNEROWNEROWNER',
  amount: 100n,
  ownerBalance: 0n,
  isClaimable: false,
  approval: {
    owner: 'OWNEROWNEROWNEROWNER',
    round: 1,
    amount: '100',
    spender: 'SPENDER',
    timestamp: 1,
    contractId: 1,
    transactionId: 'TX',
  },
};

beforeEach(() => {
  mockUseDarkTheme = false;
  expect(lightTheme).toBeDefined();
});

describe('ClaimableTokenItem unknown balance (TASK-188)', () => {
  it('renders "Unavailable" and never "Insufficient" when the balance is unknown', async () => {
    const { queryByText } = await render(
      <ClaimableTokenItem
        item={{ ...baseItem, ownerBalanceUnknown: true }}
        onPress={jest.fn()}
      />
    );

    expect(queryByText('Unavailable')).toBeTruthy();
    expect(queryByText('Insufficient')).toBeNull();
  });

  it('still renders "Insufficient" for a genuinely insufficient balance', async () => {
    const { queryByText } = await render(
      <ClaimableTokenItem
        item={{ ...baseItem, ownerBalanceUnknown: false }}
        onPress={jest.fn()}
      />
    );

    expect(queryByText('Insufficient')).toBeTruthy();
    expect(queryByText('Unavailable')).toBeNull();
  });

  it('gives the unknown badge a valid background in the DARK theme too', async () => {
    // Regression guard for `theme.colors.textMuted + '20'`: `textMuted` is
    // `rgba(...)` in the dark theme, so an appended alpha suffix produces an
    // invalid color string and the badge silently loses its background.
    mockUseDarkTheme = true;
    const { getByTestId } = await render(
      <ClaimableTokenItem
        item={{ ...baseItem, ownerBalanceUnknown: true }}
        onPress={jest.fn()}
      />
    );

    const style = StyleSheet.flatten(
      getByTestId('claimable-unknown-badge').props.style
    );
    expect(typeof style.backgroundColor).toBe('string');
    expect(style.backgroundColor).not.toMatch(/^rgba\(.*\)[0-9a-f]+$/i);
    expect(darkTheme.colors.surfaceAlt).toBe(style.backgroundColor);
  });

  it('says that the amount is unknown without decimals, and cannot be pressed', async () => {
    const onPress = jest.fn();
    const view = await render(
      <ClaimableTokenItem
        item={{ ...baseItem, tokenDecimals: undefined, ownerBalance: 500n }}
        onPress={onPress}
      />
    );
    expect(view.getByText('Unknown amount')).toBeTruthy();
    expect(view.queryByText('100')).toBeNull();
    expect(view.getByText('Unavailable')).toBeTruthy();
    expect(view.queryByText('Insufficient')).toBeNull();
    await fireEvent.press(view.getByText('Test Token'));
    expect(onPress).not.toHaveBeenCalled();
  });

  it('shows the amount of a token with zero decimals', async () => {
    const view = await render(
      <ClaimableTokenItem item={baseItem} onPress={jest.fn()} />
    );
    expect(view.getByText('100')).toBeTruthy();
    expect(view.queryByText('Unknown amount')).toBeNull();
  });

  it('renders no badge at all for a claimable item', async () => {
    const { queryByText } = await render(
      <ClaimableTokenItem
        item={{ ...baseItem, ownerBalance: 500n, isClaimable: true }}
        onPress={jest.fn()}
      />
    );

    expect(queryByText('Insufficient')).toBeNull();
    expect(queryByText('Unavailable')).toBeNull();
  });
});

it('hides a row with its own button, which an insufficient row lacks', async () => {
  const onPress = jest.fn();
  const onToggleHidden = jest.fn();
  const row = (item: ClaimableItem) => (
    <ClaimableTokenItem
      item={item}
      onPress={onPress}
      onToggleHidden={onToggleHidden}
    />
  );
  const view = await render(
    row({ ...baseItem, ownerBalance: 500n, isClaimable: true })
  );
  await fireEvent.press(view.getByRole('button', { name: 'Hide Test Token' }));
  expect(onToggleHidden).toHaveBeenCalledTimes(1);
  expect(onPress).not.toHaveBeenCalled();

  await view.rerender(row(baseItem));
  expect(view.getByText('Insufficient')).toBeTruthy();
  expect(view.queryByRole('button', { name: 'Hide Test Token' })).toBeNull();
});
