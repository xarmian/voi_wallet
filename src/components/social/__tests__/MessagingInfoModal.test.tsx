/**
 * What the sheet tells people about messaging, and that its title and its way
 * out stay on a small screen while the rest scrolls.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { lightTheme as mockTheme } from '@/constants/themes';
import MessagingInfoModal from '../MessagingInfoModal';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 320, height: 480, scale: 2, fontScale: 2 }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 20, bottom: 10, left: 0, right: 0 }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));

const ITEMS = [
  [
    'End-to-End Encrypted',
    'Messages are encrypted before being sent. Only you and the recipient can read them.',
  ],
  [
    'Blockchain Powered',
    'Each message is a transaction on the Voi blockchain. Messages are permanent and cannot be deleted.',
  ],
  [
    'Network Fee',
    'Each message costs a small network fee, shown above the message box. Post-quantum accounts pay three times as much.',
  ],
  [
    'Metadata is Visible',
    'While message content is encrypted, sender/receiver addresses and timestamps are visible on-chain.',
  ],
  [
    'Keep Every Device Updated',
    'All of your devices need the updated app to read new messages.',
  ],
  [
    'If Your Recovery Phrase Leaked',
    "Upgrading to post-quantum doesn't protect chat if your recovery phrase leaked.",
  ],
  ['Not Yet Post-Quantum', 'Chat encryption itself is not post-quantum yet.'],
];

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
};
const around = (node: unknown) => {
  const nodes: Node[] = [];
  for (let n = (node as Node).parent; n; n = n.parent) nodes.push(n);
  return nodes;
};
const scrollAround = (node: unknown) =>
  around(node).find(({ type }) => type === 'RCTScrollView');
const textsIn = (node: unknown): string[] =>
  typeof node === 'string'
    ? [node]
    : ((node as { children?: unknown[] } | null)?.children ?? []).flatMap(
        textsIn
      );

const onClose = jest.fn();
const open = () => render(<MessagingInfoModal visible onClose={onClose} />);
beforeEach(() => onClose.mockClear());

it('says these things, in this order, and names no amount', async () => {
  const view = await open();
  expect(textsIn(view.toJSON())).toEqual([
    'How Messaging Works',
    ...ITEMS.flat(),
    'Got it',
  ]);
});

it('scrolls what it says, and keeps the title and Got it in view', async () => {
  const view = await open();
  const scroll = scrollAround(view.getByText(ITEMS[0][0]));
  expect(scroll).toBeTruthy();
  for (const text of ITEMS.flat())
    expect(scrollAround(view.getByText(text))).toBe(scroll);

  const title = view.getByText('How Messaging Works');
  const done = view.getByText('Got it');
  for (const node of [title, done]) expect(scrollAround(node)).toBeUndefined();
  // One box no higher than the screen's free height holds all three.
  const { lg } = mockTheme.spacing;
  const limited = around(scroll).find(
    ({ props }) =>
      StyleSheet.flatten(props.style as never)?.['maxHeight'] ===
      480 - 20 - 10 - 4 * lg
  );
  expect(limited).toBeTruthy();
  expect(around(title)).toContain(limited);
  expect(around(done)).toContain(limited);
});

it.each([
  ['Got it', 'text'],
  ['Close', 'label'],
  ['messaging-info-backdrop', 'testID'],
])('closes from %s', async (name, by) => {
  const view = await open();
  await fireEvent.press(
    by === 'text'
      ? view.getByText(name)
      : by === 'label'
        ? view.getByLabelText(name)
        : view.getByTestId(name)
  );
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('does not close when what it says is touched', async () => {
  const view = await open();
  await fireEvent.press(view.getByText(ITEMS[0][0]));
  expect(onClose).not.toHaveBeenCalled();
});

it('presents the messaging title and dismissal button in a glass sheet', async () => {
  const view = await open();
  expect(
    view.getByRole('header', { name: 'How Messaging Works' })
  ).toBeTruthy();
  expect(
    around(view.getByText('Got it')).some(
      ({ props }) => props.accessibilityViewIsModal
    )
  ).toBe(true);
  await fireEvent.press(view.getByRole('button', { name: 'Got it' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
