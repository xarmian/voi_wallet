/**
 * A transaction history row under large text: the type and the date wrap, so
 * 'Received' never splits, and the amount is fitted to one line, so it never
 * splits inside its digits.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import { lightTheme } from '@/constants/themes';
import type { TransactionInfo } from '@/types/wallet';
import TransactionListItem from '../TransactionListItem';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () =>
    require('@/services/network/config').getNetworkConfig('voi-mainnet'),
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/NativeTokenIcon', () => () => null);
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('../TransactionAddressDisplay', () => () => null);

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 390,
    height: 844,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

const TIMESTAMP = new Date(2024, 0, 2).getTime();

const renderRow = async () => {
  const view = await render(
    <TransactionListItem
      transaction={
        {
          id: 'tx',
          type: 'payment',
          from: 'OTHER',
          to: 'ME',
          amount: 1_500_000n,
          timestamp: TIMESTAMP,
        } as unknown as TransactionInfo
      }
      activeAccountAddress="ME"
      onPress={() => {}}
    />
  );
  const type = view.getByText('Received');
  const date = view.getByText(new Date(TIMESTAMP).toLocaleDateString());
  const header = date.parent!;
  // The type stays with its icon, beside the date.
  expect(type.parent!.parent).toBe(header);
  return {
    type: StyleSheet.flatten(type.props.style),
    typeMultiplier: type.props.maxFontSizeMultiplier,
    typeGroup: StyleSheet.flatten(type.parent!.props.style),
    header: StyleSheet.flatten(header.props.style),
    amount: view.getByText(/^\+.* VOI$/),
  };
};

it('is unchanged at the default text size', async () => {
  mockFontScale = 1;
  const { type, typeMultiplier, typeGroup, header, amount } = await renderRow();

  expect(type).toMatchObject({ flexGrow: 1, width: 0 });
  expect(typeMultiplier).toBeUndefined();
  expect(typeGroup).toStrictEqual({
    flexGrow: 1,
    width: 0,
    flexDirection: 'row',
    alignItems: 'center',
  });
  expect(header).toStrictEqual({
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: lightTheme.spacing.xs,
  });
  expect(amount.props.numberOfLines).toBeUndefined();
  expect(amount.props.adjustsFontSizeToFit).toBeUndefined();
  expect(StyleSheet.flatten(amount.props.style).alignSelf).toBe('flex-start');
});

it.each([2, 3.1])(
  'wraps the type and date and fits the amount at font scale %s',
  async (fontScale) => {
    mockFontScale = fontScale;
    const { type, typeMultiplier, typeGroup, header, amount } =
      await renderRow();

    expect(type).not.toHaveProperty('width');
    expect(type.flexShrink).toBe(1);
    // 'Received', 8 characters, on the 203 its icons and the paddings leave.
    expect(typeMultiplier).toBeCloseTo(203 / (8 * 16 * 0.62), 5);
    expect(typeGroup).toStrictEqual({
      flexDirection: 'row',
      alignItems: 'center',
      flexGrow: 1,
      flexShrink: 0,
      flexBasis: 'auto',
      maxWidth: '100%',
    });
    expect(header.flexWrap).toBe('wrap');
    expect(amount.props.numberOfLines).toBe(1);
    expect(amount.props.adjustsFontSizeToFit).toBe(true);
    expect(StyleSheet.flatten(amount.props.style).alignSelf).toBe('stretch');
  }
);

it.each([1, 3.1])(
  'keeps an application id whole at font scale %s',
  async (fontScale) => {
    mockFontScale = fontScale;
    const view = await render(
      <TransactionListItem
        transaction={
          {
            id: 'tx',
            type: 'application-call',
            from: 'ME',
            to: '',
            amount: 0n,
            timestamp: TIMESTAMP,
            applicationId: 745046173,
          } as unknown as TransactionInfo
        }
        activeAccountAddress="ME"
        onPress={() => {}}
      />
    );

    const { maxFontSizeMultiplier } = view.getByText('App 745046173').props;
    if (fontScale === 1) expect(maxFontSizeMultiplier).toBeUndefined();
    else expect(maxFontSizeMultiplier).toBeCloseTo(203 / (9 * 14 * 0.62), 5);
  }
);
