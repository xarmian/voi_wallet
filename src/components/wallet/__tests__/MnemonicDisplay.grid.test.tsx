import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import MnemonicDisplay from '../MnemonicDisplay';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});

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

const PHRASE =
  'bluebell orchard lantern maple robin meadow tulip breeze acorn moss ' +
  'brook pebble clover daisy fern willow thistle birch hazel spruce ' +
  'violet sparrow pine juniper snowdrop';
const WORDS = PHRASE.split(' ');
// The concealed grid is hidden from accessibility; layout checks still reach it.
const HIDDEN = { includeHiddenElements: true };

beforeEach(() => {
  mockFontScale = 1;
});

function cellWidth(index = 0) {
  const cell = screen.getByTestId(`mnemonic-word-cell-${index}`, HIDDEN);
  return StyleSheet.flatten(cell.props.style).width;
}

function reportWrap(index = 0) {
  return fireEvent(screen.getByText(WORDS[index], HIDDEN), 'textLayout', {
    nativeEvent: { lines: [{}, {}] },
  });
}

function measureGrid(width: number) {
  return fireEvent(screen.getByTestId('mnemonic-grid', HIDDEN), 'layout', {
    nativeEvent: { layout: { width, height: 0, x: 0, y: 0 } },
  });
}

it('starts the grid at four columns', async () => {
  await render(<MnemonicDisplay layout="grid" mnemonic={PHRASE} />);
  expect(cellWidth()).toBe('23%');
});

it('widens the whole grid one column at a time and stops at one', async () => {
  await render(<MnemonicDisplay layout="grid" mnemonic={PHRASE} />);
  await reportWrap(24);
  expect(cellWidth()).toBe('31%');
  await reportWrap(1);
  expect(cellWidth()).toBe('48%');
  await reportWrap(0);
  expect(cellWidth(24)).toBe('100%');
  await reportWrap(2);
  expect(cellWidth(3)).toBe('100%');
});

it('steps down only once for multiple wraps in the same render', async () => {
  await render(<MnemonicDisplay layout="grid" mnemonic={PHRASE} />);
  await act(async () => {
    await reportWrap(0);
    await reportWrap(1);
    await reportWrap(2);
  });
  expect(cellWidth()).toBe('31%');
});

it('keeps four columns for a single line', async () => {
  await render(<MnemonicDisplay layout="grid" mnemonic={PHRASE} />);
  await fireEvent(screen.getByText(WORDS[0]), 'textLayout', {
    nativeEvent: { lines: [{}] },
  });
  expect(cellWidth()).toBe('23%');
});

it('resets only when the measured grid width changes', async () => {
  await render(<MnemonicDisplay layout="grid" mnemonic={PHRASE} />);
  await measureGrid(277);
  await reportWrap();
  expect(cellWidth()).toBe('31%');
  await measureGrid(277);
  expect(cellWidth()).toBe('31%');
  await measureGrid(340);
  expect(cellWidth()).toBe('23%');
  await measureGrid(277);
  expect(cellWidth()).toBe('23%');
});

it('keeps the fit for a new phrase and still steps down on a wrap', async () => {
  await render(<MnemonicDisplay layout="grid" mnemonic={PHRASE} />);
  await reportWrap();
  expect(cellWidth()).toBe('31%');
  await screen.rerender(
    <MnemonicDisplay layout="grid" mnemonic={PHRASE.replace('pine', 'rose')} />
  );
  expect(cellWidth()).toBe('31%');
  expect(screen.getByText('rose')).toBeTruthy();
  await reportWrap();
  expect(cellWidth()).toBe('48%');
});

it('resets when the font scale changes', async () => {
  await render(<MnemonicDisplay layout="grid" mnemonic={PHRASE} />);
  await reportWrap();
  expect(cellWidth()).toBe('31%');
  mockFontScale = 1.5;
  await screen.rerender(<MnemonicDisplay layout="grid" mnemonic={PHRASE} />);
  expect(cellWidth()).toBe('23%');
});

it('measures words under the blur overlay', async () => {
  await render(<MnemonicDisplay layout="grid" mnemonic={PHRASE} isBlurred />);
  await reportWrap();
  expect(cellWidth()).toBe('31%');
  expect(screen.getByText('Recovery phrase hidden for security')).toBeTruthy();
});

it('keeps compact cells at two columns without measuring words', async () => {
  await render(<MnemonicDisplay layout="compact" mnemonic={PHRASE} />);
  for (const word of WORDS) {
    const text = screen.getByText(word);
    expect(StyleSheet.flatten(text.parent!.props.style).width).toBe('48%');
    expect(text.props.onTextLayout).toBeUndefined();
  }
});

it.each(['grid', 'compact'] as const)(
  'renders all 25 words in full in the %s layout',
  async (layout) => {
    await render(<MnemonicDisplay layout={layout} mnemonic={PHRASE} />);
    expect(WORDS).toHaveLength(25);
    for (const word of WORDS) {
      const text = screen.getByText(word);
      expect(text.props.numberOfLines).toBeUndefined();
      expect(text.props.ellipsizeMode).toBeUndefined();
      expect(text.props.adjustsFontSizeToFit).toBeUndefined();
    }
  }
);
