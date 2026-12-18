// The WalletConnect account row is one switch for screen readers: it names the
// account, carries the on / off state, and hides the inner Switch so VoiceOver
// and TalkBack each have a single control to focus.
import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { lightTheme } from '@/constants/themes';
import { fireEvent, render, within } from '@testing-library/react-native';
import AccountSelectionItem from '../AccountSelectionItem';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { clearRekeyDisplayStatus } from '@/store/rekeyDisplayStatus';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
// Distinguishable from the raw address, so the label is seen to use it.
jest.mock('@/services/walletconnect/utils', () => ({
  truncateAddress: (a: string) => `trunc:${a}`,
}));

const mount = (
  overrides: Partial<AccountMetadata> = {},
  isSelected = false,
  onToggleSelection = jest.fn()
) =>
  render(
    <AccountSelectionItem
      account={
        {
          id: 'a',
          address: 'ADDR',
          type: AccountType.STANDARD,
          label: 'Main',
          ...overrides,
        } as AccountMetadata
      }
      isSelected={isSelected}
      onToggleSelection={onToggleSelection}
    />
  );

type View = Awaited<ReturnType<typeof mount>>;

// The one accessible switch, which must be the row holding the account text,
// not the inner Switch.
const rowOf = (view: View) => {
  const row = view.getByRole('switch');
  expect(within(row).getByText('trunc:ADDR')).toBeTruthy();
  return row;
};

beforeEach(() => clearRekeyDisplayStatus());

it.each([true, false])(
  'exposes the row as a switch checked=%s',
  async (isSelected) => {
    const view = await mount({}, isSelected);
    const row = rowOf(view);
    expect(row.props.accessibilityRole).toBe('switch');
    expect(row.props.accessibilityState?.checked).toBe(isSelected);
  }
);

it('labels the row with the account label, truncated address and type', async () => {
  const view = await mount();
  expect(rowOf(view).props.accessibilityLabel).toBe(
    'Main, trunc:ADDR, standard'
  );
});

it('starts the label with the truncated address when the account has no label', async () => {
  const view = await mount({ label: '' });
  const label: string = rowOf(view).props.accessibilityLabel;
  expect(label).toBe('trunc:ADDR, standard');
  expect(label.split('trunc:ADDR')).toHaveLength(2);
});

it('labels an unconfirmed rekeyed account with the type text the row shows', async () => {
  const view = await mount({ type: AccountType.REKEYED });
  const shown = view.getByText(/rekeyed/).props.children;
  expect(shown).toBe(`${AccountType.REKEYED} (checking)`);
  expect(rowOf(view).props.accessibilityLabel).toBe(
    `Main, trunc:ADDR, ${shown}`
  );
});

it('hides the inner Switch from screen readers', async () => {
  const view = await mount();
  const row = rowOf(view);
  const inner = view
    .getAllByRole('switch', { includeHiddenElements: true })
    .filter((e) => e !== row);
  expect(inner).toHaveLength(1);
  expect(inner[0]).toHaveProp('accessibilityElementsHidden', true);
  expect(inner[0]).toHaveProp(
    'importantForAccessibility',
    'no-hide-descendants'
  );
});

it('toggles the account when the row is pressed', async () => {
  const onToggle = jest.fn();
  const view = await mount({}, false, onToggle);
  await fireEvent.press(rowOf(view));
  expect(onToggle).toHaveBeenCalledWith('a');
});

jest.mock('expo-blur', () => ({
  BlurView: () =>
    require('react').createElement(require('react-native').View, {
      testID: 'blur',
    }),
}));

it('renders a glass account row without native blur on iOS', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.spyOn(Platform, 'Version', 'get').mockReturnValue(26);
  try {
    const view = await mount();
    expect(rowOf(view)).toBeVisible();
    expect(
      view.queryAllByTestId('blur', { includeHiddenElements: true })
    ).toHaveLength(0);
    expect(
      view.container.queryAll(
        (node) =>
          StyleSheet.flatten(node.props.style)?.borderTopColor ===
          lightTheme.glassLevels[2].highlight
      )
    ).toHaveLength(1);
  } finally {
    jest.restoreAllMocks();
  }
});
