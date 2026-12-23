import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { lightTheme } from '@/constants/themes';
import { wordFitMultiplier } from '@/hooks/useEnlargedText';
import { formatAddress } from '@/utils/address';
import type { GroupRow } from '@/store/groupsStore';
import AccountRecipientModal from '../AccountRecipientModal';

let mockSession: number | null = 1;
jest.mock('@/screens/social/useMessagingSession', () => ({
  useMessagingSession: () => mockSession,
}));
const mockWindowWidth = 375;
let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: mockWindowWidth,
    height: 812,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));

const mockState = {
  groups: {} as Record<string, Partial<GroupRow>>,
  isLoading: false,
  refresh: jest.fn(async () => {}),
};
jest.mock('@/store/groupsStore', () => ({
  useGroupsStore: Object.assign(
    (select: (state: typeof mockState) => unknown) => select(mockState),
    { getState: () => mockState }
  ),
  // The store's own hook: the active account's rows, hidden or not.
  useGroupRows: (hidden = false) =>
    Object.values(mockState.groups).filter(
      (row) => (row.hidden ?? false) === hidden
    ),
}));
const mockAccount = {
  id: 'account',
  address: makeAddress(4),
  label: 'Neighborhood savings',
};
const mockFriend = {
  id: 'friend',
  address: makeAddress(5),
  envoiName: 'neighborhood.voi',
  isFavorite: true,
};
jest.mock('@/store/walletStore', () => ({
  useAccounts: () => [mockAccount],
  useActiveAccount: () => null,
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/store/friendsStore', () => ({
  useSortedFriends: () => [mockFriend],
  useFriendsStore: (select: (state: unknown) => unknown) =>
    select({ isInitialized: true }),
}));
jest.mock('@gorhom/bottom-sheet', () => {
  const { useImperativeHandle } = require('react');
  return {
    BottomSheetModal: function MockSheet({
      children,
      ref,
      onChange,
    }: {
      children: React.ReactNode;
      ref: React.Ref<unknown>;
      onChange: (index: number) => void;
    }) {
      useImperativeHandle(ref, () => ({
        present: () => onChange(0),
        dismiss: () => onChange(-1),
      }));
      return children;
    },
    BottomSheetFlatList: require('react-native').FlatList,
    useBottomSheet: () => ({ close: () => {} }),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 0 }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/network', () => ({}));
jest.mock('@/services/envoi', () => ({}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/account/AccountAvatar', () => () => null);

const alpha = makeAddress(1);
const zulu = makeAddress(2);
const unnamed = makeAddress(3);
const onClose = jest.fn();
const onAccountSelect = jest.fn();
const picker = (showGroups?: boolean, isVisible = true) => (
  <AccountRecipientModal
    isVisible={isVisible}
    showGroups={showGroups}
    onClose={onClose}
    onAccountSelect={onAccountSelect}
  />
);
async function openGroups() {
  const view = await render(picker(true));
  await fireEvent.press(view.getByRole('tab', { name: 'Groups' }));
  return view;
}

beforeEach(() => {
  mockSession = 1;
  mockFontScale = 1;
  const member = {
    membership: 'member' as const,
    hidden: false,
    members: [alpha, zulu, unnamed].map((account) => ({
      account,
      signer: account,
    })),
  };
  mockState.isLoading = false;
  mockState.groups = {
    [zulu]: { ...member, group: zulu, name: 'Zulu' },
    [unnamed]: { ...member, group: unnamed },
    [alpha]: { ...member, group: alpha, name: 'alpha' },
    removed: {
      ...member,
      group: 'removed',
      name: 'Former',
      membership: 'removed',
    },
    unknown: {
      ...member,
      group: 'unknown',
      name: 'Unknown',
      membership: 'unknown',
    },
    pending: { group: 'pending', name: 'Pending', hidden: false },
    hidden: { ...member, group: 'hidden', name: 'Hidden', hidden: true },
  };
});

it('keeps the two original tabs and skips refresh by default', async () => {
  const view = await render(picker());
  expect(view.getAllByRole('tab')).toHaveLength(2);
  expect(view.queryByText('Groups')).toBeNull();
  expect(mockState.refresh).not.toHaveBeenCalled();
});

it.each([false, true])(
  'fits whole tab words only when text is enlarged (showGroups=%s)',
  async (showGroups) => {
    const labels = showGroups
      ? ['Accounts', 'Friends', 'Groups']
      : ['Accounts', 'Friends'];
    // Three tabs stack the icon above the label; two put the 20 pt icon and
    // its xs margin beside it.
    const width = showGroups
      ? (mockWindowWidth - 2 * lightTheme.spacing.lg) / 3
      : (mockWindowWidth - 2 * lightTheme.spacing.lg) / 2 -
        20 -
        lightTheme.spacing.xs;
    const view = await render(picker(showGroups));
    for (const label of labels) {
      const { props } = view.getByText(label);
      expect(props.maxFontSizeMultiplier).toBeUndefined();
      expect(props.numberOfLines).toBeUndefined();
    }

    mockFontScale = 3.1;
    await view.rerender(picker(showGroups));
    for (const label of labels) {
      const { props } = view.getByText(label);
      const { fontSize } = StyleSheet.flatten(props.style);
      const multiplier = props.maxFontSizeMultiplier;
      expect(props.numberOfLines).toBeUndefined();
      expect(multiplier).toBeDefined();
      expect(multiplier).toBe(wordFitMultiplier(label, fontSize, width));
      const longest = Math.max(
        ...label.split(/\s+/).map((word) => word.length)
      );
      expect(multiplier * fontSize * 0.62 * longest).toBeLessThanOrEqual(width);
    }
  }
);

it.each([
  { tab: 'Accounts', name: mockAccount.label, extra: 0 },
  {
    tab: 'Friends',
    name: mockFriend.envoiName,
    extra: 16 + lightTheme.spacing.xs,
  },
  { tab: 'Groups', name: 'Neighborhood association board', extra: 0 },
])(
  'fits the $tab row name only when enlarged',
  async ({ tab, name, extra }) => {
    if (tab === 'Groups') mockState.groups[alpha].name = name;
    const view = await render(picker(true));
    await fireEvent.press(view.getByText(tab));
    expect(view.getByText(name).props.maxFontSizeMultiplier).toBeUndefined();

    mockFontScale = 3.1;
    await view.rerender(picker(true));
    const { lg, sm, md } = lightTheme.spacing;
    // Row margins, padding, avatar, text inset, chevron and optional star.
    const width = mockWindowWidth - 2 * (lg + sm) - 40 - md - 20 - extra;
    const { props } = view.getByText(name);
    expect(props.maxFontSizeMultiplier).toBe(
      wordFitMultiplier(name, 16, width)
    );
    expect(props.numberOfLines).toBeUndefined();
  }
);

it.each([
  { tab: 'Accounts', address: mockAccount.address },
  { tab: 'Friends', address: mockFriend.address },
  { tab: 'Groups', address: alpha },
])(
  'fits the $tab address on one line only when enlarged',
  async ({ tab, address }) => {
    const shortened = formatAddress(address);
    const view = await render(picker(true));
    await fireEvent.press(view.getByText(tab));
    const original = view.getByText(shortened);
    expect(original.props.numberOfLines).toBeUndefined();
    expect(original.props.adjustsFontSizeToFit).toBeUndefined();
    if (tab === 'Groups') {
      expect(original.parent).toBe(view.getByText(`3 members · ${shortened}`));
    }

    mockFontScale = 3.1;
    await view.rerender(picker(true));
    const enlarged = view.getByText(shortened);
    expect(enlarged.props.numberOfLines).toBe(1);
    expect(enlarged.props.adjustsFontSizeToFit).toBe(true);
    if (tab === 'Groups') {
      expect(enlarged.parent).toBe(view.getByText('alpha').parent);
      expect(view.getAllByText('3 members')).toHaveLength(3);
    }
  }
);

it('lists only visible member groups in display name order', async () => {
  const view = await openGroups();
  expect(
    view.getByRole('tab', { name: 'Groups', selected: true })
  ).toBeTruthy();
  const rows = view.getAllByRole('button', { name: /group/i });
  expect(rows.map((row) => row.props.accessibilityLabel)).toEqual([
    `alpha, group, ${formatAddress(alpha)}`,
    `Group chat, group, ${formatAddress(unnamed)}`,
    `Zulu, group, ${formatAddress(zulu)}`,
  ]);
  expect(rows[0].props.accessibilityHint).toBe(
    'Selects this group as the recipient'
  );
  expect(view.getAllByText(/3 members/)).toHaveLength(3);
  expect(view.getByText('Group chat')).toBeTruthy();
});

it('searches group names and addresses case-insensitively', async () => {
  const view = await openGroups();
  const search = view.getByPlaceholderText('Search...');
  await fireEvent.changeText(search, 'ALPh');
  expect(view.getByText('alpha')).toBeTruthy();
  expect(view.queryByText('Zulu')).toBeNull();
  await fireEvent.changeText(search, zulu.toLowerCase());
  expect(view.getByText('Zulu')).toBeTruthy();
  expect(view.queryByText('alpha')).toBeNull();
  await fireEvent.changeText(search, 'no match');
  expect(view.getByText('No groups found')).toBeTruthy();
  expect(view.getByText('Try adjusting your search query.')).toBeTruthy();
});

it.each([
  [alpha, 'alpha'],
  [unnamed, 'Group chat'],
])('selects %s with its display name and closes', async (address, name) => {
  const view = await openGroups();
  await fireEvent.press(view.getByText(name));
  expect(onAccountSelect).toHaveBeenCalledWith(address, name);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('refreshes once per opening and returns to Accounts when groups are disabled', async () => {
  mockState.refresh.mockRejectedValueOnce(new Error('offline'));
  const view = await render(picker(true, false));
  expect(mockState.refresh).not.toHaveBeenCalled();
  await view.rerender(picker(true));
  expect(mockState.refresh).toHaveBeenCalledTimes(1);
  await fireEvent.press(view.getByText('Groups'));
  await view.rerender(picker(false));
  expect(
    view.getByRole('tab', { name: 'My accounts', selected: true })
  ).toBeTruthy();
  await view.rerender(picker(true));
  expect(mockState.refresh).toHaveBeenCalledTimes(1);
  await fireEvent.press(view.getByText('Groups'));
  await fireEvent.changeText(view.getByPlaceholderText('Search...'), 'alpha');
  await view.rerender(picker(true, false));
  await view.rerender(picker(true));
  expect(mockState.refresh).toHaveBeenCalledTimes(2);
  expect(
    view.getByRole('tab', { name: 'My accounts', selected: true })
  ).toBeTruthy();
  expect(view.getByPlaceholderText('Search...').props.value).toBe('');
});

it('refreshes once more after unlocking with the picker open', async () => {
  const view = await openGroups();
  expect(mockState.refresh).toHaveBeenCalledTimes(1);
  mockSession = null;
  await view.rerender(picker(true));
  expect(mockState.refresh).toHaveBeenCalledTimes(1);
  mockSession = 2;
  await view.rerender(picker(true));
  await view.rerender(picker(true));
  expect(mockState.refresh).toHaveBeenCalledTimes(2);
});

it('waits for unlock when the picker opens while locked', async () => {
  mockSession = null;
  const view = await render(picker(true));
  expect(mockState.refresh).not.toHaveBeenCalled();
  mockSession = 1;
  await view.rerender(picker(true));
  expect(mockState.refresh).toHaveBeenCalledTimes(1);
});

it('distinguishes loading groups from an empty membership list', async () => {
  mockState.groups = {};
  mockState.isLoading = true;
  const view = await openGroups();
  expect(view.getByText('Loading groups…')).toBeTruthy();
  mockState.isLoading = false;
  await view.rerender(picker(true));
  expect(view.getByText('No groups yet')).toBeTruthy();
  expect(view.getByText("Groups you're a member of appear here.")).toBeTruthy();
});
