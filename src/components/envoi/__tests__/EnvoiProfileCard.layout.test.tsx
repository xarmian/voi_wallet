/**
 * The profile card under large text: the avatar and the name wrap, so the
 * name gets the card's width, and the name is enlarged only as far as its
 * longest word fits that width. An address shown for want of a name can break
 * anywhere and is not limited.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { render, within } from '@testing-library/react-native';

import { makeAddress } from '@/__tests__/fixtures/algorand';
import { lightTheme } from '@/constants/themes';
import { formatAddress } from '@/utils/address';
import EnvoiProfileCard from '../EnvoiProfileCard';

jest.mock('@/services/wallet/falconRecordCheck', () => ({
  verifyFalconRecord: jest.fn(),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ wallet: null }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
const mockAvatar = jest.fn();
jest.mock('@/components/account/AccountAvatar', () => (props: unknown) => {
  mockAvatar(props);
  return null;
});
jest.mock('@/components/common/GlassCard', () => {
  const { GlassCard } = jest.requireActual('@/components/common/GlassCard');
  return {
    GlassCard: (props: React.ComponentProps<typeof GlassCard>) => (
      <GlassCard {...props} testID="profile-card" />
    ),
  };
});

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 402,
    height: 874,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

const ADDRESS = 'OTHERADDRESSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

it('keeps the profile in its own glass card by default', async () => {
  const view = await render(
    <EnvoiProfileCard address={ADDRESS} name="someone.voi" />
  );
  const card = within(view.getByTestId('profile-card'));
  expect(card.getByText('someone.voi')).toBeTruthy();
  expect(card.getByText(formatAddress(ADDRESS))).toBeTruthy();
});

it('shows the name and address without a second glass card when embedded', async () => {
  const view = await render(
    <EnvoiProfileCard embedded address={ADDRESS} name="someone.voi" />
  );
  expect(view.queryByTestId('profile-card')).toBeNull();
  expect(view.getByText('someone.voi')).toBeTruthy();
  expect(view.getByText(formatAddress(ADDRESS))).toBeTruthy();
});

const renderName = async (name?: string) => {
  const view = await render(<EnvoiProfileCard address={ADDRESS} name={name} />);
  const text = view.getAllByText(name ?? formatAddress(ADDRESS))[0];
  return {
    props: text.props,
    info: StyleSheet.flatten(text.parent!.props.style),
    row: StyleSheet.flatten(text.parent!.parent!.props.style),
  };
};

it('keeps the name beside the avatar at the default text size', async () => {
  mockFontScale = 1;
  const { props, info, row } = await renderName('someone.voi');

  expect(props.maxFontSizeMultiplier).toBeUndefined();
  expect(info).toStrictEqual({ flexGrow: 1, width: 0 });
  expect(row).toStrictEqual({
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: lightTheme.spacing.sm,
  });
});

it('gives the name the width of the card above it', async () => {
  mockFontScale = 3.1;
  const { props, info, row } = await renderName('someone.voi');

  expect(row).toMatchObject({ flexWrap: 'wrap' });
  expect(info).toStrictEqual({
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 'auto',
    maxWidth: '100%',
  });
  // 402 less the widest screen padding (16), the card's (24) and the glass
  // card's own (16) on each side.
  expect(props.maxFontSizeMultiplier).toBeCloseTo(290 / (11 * 20 * 0.62), 5);
});

it('does not limit an address shown as the name', async () => {
  mockFontScale = 3.1;
  const { props } = await renderName();

  expect(props.maxFontSizeMultiplier).toBeUndefined();
});

it('keeps the short address by default for a named profile', async () => {
  const address = makeAddress(22);
  const view = await render(
    <EnvoiProfileCard address={address} name="alice.voi" />
  );
  expect(
    view.getByText(address.slice(0, 6) + '...' + address.slice(-4))
  ).toBeTruthy();
  expect(view.queryByText(address)).toBeNull();
});

it('can display a saved friend without requesting an avatar', async () => {
  await render(<EnvoiProfileCard address={ADDRESS} lookupAvatar={false} />);
  expect(mockAvatar).toHaveBeenCalledWith(
    expect.objectContaining({ useEnvoiAvatar: false })
  );
});
