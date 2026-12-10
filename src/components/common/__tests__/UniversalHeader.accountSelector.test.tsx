/**
 * UniversalHeader gives the account selector one fixed-size slot on every
 * screen: avatar and chevron, never the account's name or address, whatever
 * width the row would allow. The title gets all the remaining width.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

import UniversalHeader from '../UniversalHeader';
import { ACCOUNT_SELECTOR_WIDTH } from '@/components/account/AccountSelector';

const ADDRESS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LONG_LABEL = `Quarterly Treasury ${'x'.repeat(61)}`;

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock(
  '@expo/vector-icons',
  () => ({
    Ionicons: () => null,
  }),
  { virtual: true }
);
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => ({
    address: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    label: `Quarterly Treasury ${'x'.repeat(61)}`,
  }),
  useActiveAccountBalance: () => ({ balance: undefined, isLoading: false }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));
jest.mock('@/components/account/AccountAvatar', () => () => null);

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

afterEach(() => {
  mockFontScale = 1;
});

const layout = (width: number) => ({
  nativeEvent: { layout: { x: 0, y: 0, width, height: 40 } },
});

const showsAccount = new RegExp(
  [
    LONG_LABEL.slice(0, 9),
    ADDRESS.slice(0, 6),
    ADDRESS.slice(-4),
    '\\.\\.\\.',
  ].join('|')
);

const renderHeader = (title = 'Voi Wallet') =>
  render(
    <UniversalHeader
      title={title}
      showAccountSelector
      onAccountSelectorPress={() => {}}
    />
  );

// The nearest host View above a host element.
type Node = { type: unknown; parent: Node | null; props: { style?: unknown } };
const hostViewAbove = (node: Node): Node => {
  let current = node.parent;
  while (current && current.type !== 'View') current = current.parent;
  if (!current) throw new Error('no host View above the node');
  return current;
};

describe('UniversalHeader account selector slot', () => {
  it('is a fixed width that neither grows nor shrinks', async () => {
    const view = await renderHeader();
    const style = StyleSheet.flatten(
      view.getByTestId('header-account-selector').props.style
    );
    expect(typeof ACCOUNT_SELECTOR_WIDTH).toBe('number');
    expect(style.width).toBe(ACCOUNT_SELECTOR_WIDTH);
    expect(style.flexGrow).toBe(0);
    expect(style.flexShrink).toBe(0);
  });

  it('never shows the account name or address, whatever width it is laid out at', async () => {
    const view = await renderHeader();
    expect(view.queryAllByText(showsAccount)).toHaveLength(0);

    const slot = view.getByTestId('header-account-selector');
    for (const width of [40, 120, 400]) {
      await act(async () => {
        fireEvent(slot, 'layout', layout(width));
      });
      expect(view.queryAllByText(showsAccount)).toHaveLength(0);
    }
    expect(
      view.getByLabelText(`Account selector. Current account: ${LONG_LABEL}`)
    ).toBeTruthy();
  });
});

describe('UniversalHeader title', () => {
  it('takes the remaining width and gets the whole title', async () => {
    const title = 'Confirm Transaction';
    const view = await renderHeader(title);
    const titleText = view.getByRole('header');
    expect(titleText.props.children).toBe(title);
    expect(titleText.props.numberOfLines).toBe(1);

    const style = StyleSheet.flatten(
      hostViewAbove(titleText as unknown as Node).props.style as never
    );
    expect(style.flexGrow).toBe(1);
    expect(style.flexShrink).toBe(1);
    expect(style.minWidth).toBe(0);
  });

  it('may wrap onto a second line above the default text size', async () => {
    mockFontScale = 3.1;
    const view = await renderHeader('Confirm Transaction');
    expect(view.getByRole('header').props.numberOfLines).toBe(2);
  });
});
