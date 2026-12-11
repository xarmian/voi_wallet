import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import AccountAvatar from '../AccountAvatar';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { useRekeyState } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import { lightTheme } from '@/constants/themes';
import { FILL_INK_THEME } from '@/__tests__/fixtures/fillInkTheme';
jest.mock('@/store/walletStore', () => ({ useRekeyState: jest.fn() }));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () =>
    require('@/types/network').NetworkId.ALGORAND_MAINNET,
}));
jest.mock('@/services/envoi', () => ({}));
let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('@expo/vector-icons', () => ({
  Ionicons: ({ name, color }: { name: string; color: string }) => {
    const { Text } = require('react-native');
    return <Text style={{ color }}>{name}</Text>;
  },
}));
beforeEach(() => {
  mockTheme = lightTheme;
});
it.each(['loading', 'error', 'loaded'])(
  'uses derived canSign and neutral pending/error (%s)',
  async (status) => {
    jest.mocked(useRekeyState).mockReturnValue({
      status,
      isRekeyed: true,
      canSign: false,
    } as ReturnType<typeof useRekeyState>);
    const account = {
      type: AccountType.REKEYED,
      canSign: true,
      authAddress: 'STALE',
    } as AccountMetadata;
    const view = await render(
      <AccountAvatar
        address="SOURCE"
        account={account}
        useEnvoiAvatar={false}
      />
    );
    const colors = require('@/constants/themes').lightTheme.colors;
    expect(view.getByText('lock-closed').parent).toHaveStyle({
      backgroundColor: status === 'loaded' ? colors.warning : colors.textMuted,
    });
    expect(view.queryByText('key')).toBeNull();
    expect(useRekeyState).toHaveBeenCalledWith(
      'SOURCE',
      NetworkId.ALGORAND_MAINNET
    );
  }
);

it('keeps the lock neutral while the signer key is not confirmed', async () => {
  jest.mocked(useRekeyState).mockReturnValue({
    status: 'loaded',
    isRekeyed: true,
    authAddress: 'AUTH',
    canSign: false,
    custodyUnconfirmed: true,
  } as ReturnType<typeof useRekeyState>);
  const view = await render(
    <AccountAvatar
      address="SOURCE"
      account={{ type: AccountType.STANDARD } as AccountMetadata}
      useEnvoiAvatar={false}
    />
  );
  const colors = require('@/constants/themes').lightTheme.colors;
  expect(view.getByText('lock-closed').parent).toHaveStyle({
    backgroundColor: colors.textMuted,
  });
  expect(view.queryByText('key')).toBeNull();
});

it.each([
  ['lock-closed', false, 'warning', 'onWarning'],
  ['key', true, 'success', 'onSuccess'],
] as const)(
  'draws the %s badge in the ink for its fill',
  async (icon, canSign, fill, ink) => {
    mockTheme = FILL_INK_THEME;
    jest.mocked(useRekeyState).mockReturnValue({
      status: 'loaded',
      isRekeyed: true,
      authAddress: 'AUTH',
      canSign,
    } as ReturnType<typeof useRekeyState>);
    const view = await render(
      <AccountAvatar
        address="SOURCE"
        account={{ type: AccountType.STANDARD } as AccountMetadata}
        useEnvoiAvatar={false}
      />
    );
    const glyph = view.getByText(icon);
    expect(glyph.parent).toHaveStyle({
      backgroundColor: FILL_INK_THEME.colors[fill],
    });
    expect(glyph).toHaveStyle({ color: FILL_INK_THEME.colors[ink] });
  }
);

// TASK-458: while chain state loads, a refresh that saw `self` clears the
// neutral badge; a delegated or unknown refresh keeps it neutral (never a key).
it.each([
  ['self', false],
  ['delegated', true],
  [undefined, true],
] as const)(
  'loading with display status %s: neutral badge = %s',
  async (status, shown) => {
    const { recordRekeyObservation, clearRekeyDisplayStatus } =
      await import('@/store/rekeyDisplayStatus');
    const { issueRekeyObservation, stampRekeyInfo } =
      await import('@/services/network/rekeyObservation');
    clearRekeyDisplayStatus();
    if (status)
      recordRekeyObservation(
        'SOURCE',
        NetworkId.ALGORAND_MAINNET,
        stampRekeyInfo(
          status === 'self'
            ? { isRekeyed: false }
            : { isRekeyed: true, authAddress: 'AUTH' },
          issueRekeyObservation()
        )
      );
    jest
      .mocked(useRekeyState)
      .mockReturnValue({ status: 'loading' } as ReturnType<
        typeof useRekeyState
      >);
    const view = await render(
      <AccountAvatar
        address="SOURCE"
        account={{ type: AccountType.STANDARD } as AccountMetadata}
        useEnvoiAvatar={false}
      />
    );
    expect(Boolean(view.queryByText('lock-closed'))).toBe(shown);
    expect(view.queryByText('key')).toBeNull();
  }
);

// A status that couldn't be read shows a neutral question mark, named for a
// screen reader, instead of the lock.
it('loading with an unreadable status shows the unknown indicator', async () => {
  const { recordRekeyObservation, clearRekeyDisplayStatus } =
    await import('@/store/rekeyDisplayStatus');
  clearRekeyDisplayStatus();
  recordRekeyObservation('SOURCE', NetworkId.ALGORAND_MAINNET, null);
  jest
    .mocked(useRekeyState)
    .mockReturnValue({ status: 'loading' } as ReturnType<typeof useRekeyState>);
  const view = await render(
    <AccountAvatar
      address="SOURCE"
      account={{ type: AccountType.STANDARD } as AccountMetadata}
      useEnvoiAvatar={false}
    />
  );
  expect(view.getByText('help-circle')).toBeTruthy();
  expect(view.getByLabelText('Rekey status unknown')).toBeTruthy();
  expect(view.queryByText('lock-closed')).toBeNull();
  expect(view.queryByText('key')).toBeNull();
});

// The identicon draws its marks on a 4x4 grid. The indicator keeps to the
// top-right corner cell, which lies mostly outside the circle, so it never
// half-covers a mark in the cells beside it (a mark peeking out from under it).
it.each([24, 40, 80])(
  'keeps the unknown indicator inside the corner cell at size %i',
  async (size) => {
    const { recordRekeyObservation, clearRekeyDisplayStatus } =
      await import('@/store/rekeyDisplayStatus');
    clearRekeyDisplayStatus();
    recordRekeyObservation('SOURCE', NetworkId.ALGORAND_MAINNET, null);
    jest
      .mocked(useRekeyState)
      .mockReturnValue({ status: 'loading' } as ReturnType<
        typeof useRekeyState
      >);
    const view = await render(
      <AccountAvatar
        address="SOURCE"
        size={size}
        account={{ type: AccountType.STANDARD } as AccountMetadata}
        useEnvoiAvatar={false}
      />
    );
    const style = StyleSheet.flatten(
      view.getByLabelText('Rekey status unknown').props.style
    );
    const diameter = style.width as number;
    const top = style.top as number;
    const right = style.right as number;
    // Bottom edge above the second row; left edge right of the third column.
    expect(top + diameter).toBeLessThanOrEqual(size / 4 + 1e-9);
    expect(size - right - diameter).toBeGreaterThanOrEqual(
      (3 * size) / 4 - 1e-9
    );
  }
);

// The initials are sized from the circle, which doesn't grow with the text.
it.each([true, false])(
  'never enlarges the initials with the text (generated %s)',
  async (fallbackToGenerated) => {
    jest.mocked(useRekeyState).mockReturnValue({
      status: 'loaded',
      isRekeyed: false,
    } as ReturnType<typeof useRekeyState>);
    const view = await render(
      <AccountAvatar
        address="SOURCE"
        useEnvoiAvatar={false}
        fallbackToGenerated={fallbackToGenerated}
      />
    );
    expect(view.getByText('SO').props.maxFontSizeMultiplier).toBe(1);
  }
);
