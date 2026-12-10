/**
 * GlassButton layout under large text.
 *
 * Each size used to be a fixed `height` on an `overflow: hidden` container,
 * so at the largest accessibility text sizes a scaled label was clipped
 * ("I understand" drew as "I understan"; a wrapped label kept only its top
 * half). The size is now a minimum: the button is exactly as tall as before
 * at the default text size and grows with a label that needs more room.
 * Above the default text size the label may also shrink and wrap beside its
 * icon; at the default size it lays out exactly as before.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import { GlassButton } from '../GlassButton';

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

jest.mock('@/utils/haptics', () => ({
  hapticImpact: jest.fn(),
}));

jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));

jest.mock('react-native-reanimated', () => {
  const actual = jest.requireActual('react-native-reanimated/mock');
  return {
    ...actual,
    __esModule: true,
    default: actual.default ?? actual,
  };
});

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

const SIZES = [
  { size: 'sm', minHeight: 36, fontSize: 14, iconSize: 16 },
  { size: 'md', minHeight: 48, fontSize: 16, iconSize: 20 },
  { size: 'lg', minHeight: 56, fontSize: 17, iconSize: 22 },
] as const;

// A generous single-line height for a label at the default text size: the
// system fonts' natural line height is about 1.2x the font size.
const defaultLineHeight = (fontSize: number) => Math.ceil(fontSize * 1.3);

describe('GlassButton layout', () => {
  it.each(SIZES)(
    '$size: the size is a minimum height, not a fixed one',
    async ({ size, minHeight }) => {
      const { getByTestId } = await render(
        <GlassButton label="Send" size={size} onPress={() => {}} testID="btn" />
      );

      const container = StyleSheet.flatten(getByTestId('btn').props.style);
      expect(container.minHeight).toBe(minHeight);
      expect(container.height).toBeUndefined();
    }
  );

  const renderLabel = async (size: (typeof SIZES)[number]['size']) => {
    const { getByText } = await render(
      <GlassButton
        label="I understand"
        size={size}
        icon="checkmark"
        onPress={() => {}}
      />
    );
    return StyleSheet.flatten(getByText('I understand').props.style);
  };

  it.each(SIZES)(
    '$size: at the default text size the label style is exactly as before',
    async ({ size, fontSize }) => {
      const label = await renderLabel(size);

      // No flexShrink: a width-constrained button (an icon and a label in a
      // narrow slot) keeps its label on one line, as it always has.
      expect(label).toEqual({
        textAlign: 'center',
        fontSize,
        color: expect.any(String),
        fontWeight: '600',
        letterSpacing: 0.3,
      });
      expect(label.flexShrink).toBeUndefined();
    }
  );

  it.each(SIZES)(
    '$size: above the default text size the label may shrink and wrap instead of overflowing',
    async ({ size }) => {
      mockFontScale = 3.1;
      const label = await renderLabel(size);

      expect(label.flexShrink).toBe(1);
      expect(label.textAlign).toBe('center');
    }
  );

  it.each(SIZES)(
    '$size: content at the default text size fits inside the minimum height',
    async ({ size, minHeight, fontSize, iconSize }) => {
      const { getByText } = await render(
        <GlassButton label="Send" size={size} onPress={() => {}} />
      );

      // The label's host parent is the content row that carries the padding.
      const content = StyleSheet.flatten(getByText('Send').parent?.props.style);
      const paddingVertical = (content.paddingVertical as number) ?? 0;
      expect(paddingVertical).toBeGreaterThan(0);
      const tallest = Math.max(defaultLineHeight(fontSize), iconSize);
      expect(tallest + 2 * paddingVertical).toBeLessThanOrEqual(minHeight);
    }
  );

  it('lets a caller-supplied height win, as before', async () => {
    const { getByTestId } = await render(
      <GlassButton
        label="Send"
        size="md"
        style={{ height: 40 }}
        onPress={() => {}}
        testID="btn"
      />
    );

    const container = StyleSheet.flatten(getByTestId('btn').props.style);
    expect(container.height).toBe(40);
    // A leftover minHeight of 48 would override the caller's 40 in layout.
    expect(container.minHeight).toBeUndefined();
  });

  it('keeps the spinner in the loading state', async () => {
    const { getByTestId, queryByText, toJSON } = await render(
      <GlassButton label="Send" loading onPress={() => {}} testID="btn" />
    );

    expect(JSON.stringify(toJSON())).toContain('"type":"ActivityIndicator"');
    expect(queryByText('Send')).toBeNull();
    expect(StyleSheet.flatten(getByTestId('btn').props.style).minHeight).toBe(
      48
    );
  });
});
