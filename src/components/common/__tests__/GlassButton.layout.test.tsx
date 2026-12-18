/**
 * GlassButton layout under large text.
 *
 * Each size is a fixed `height` on an `overflow: hidden` container, so at the
 * largest accessibility text sizes a scaled label was clipped ("I understand"
 * drew as "I understan"; a wrapped label kept only its top half). Above the
 * default text size the height is therefore a minimum, with vertical padding
 * around a label that may shrink and wrap beside its icon, on at most one line
 * per word. At the default text size and below, the container, content and
 * label styles are exactly the fixed-height ones and the label gets no line
 * limit, so the button can't render any differently.
 */

import React from 'react';
import { StyleSheet, type ViewStyle } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { lightTheme } from '@/constants/themes';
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
    // Keep press values across renders while the mock recomputes animated styles.
    useSharedValue: (initial: number) =>
      require('react').useRef(actual.useSharedValue(initial)).current,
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
  {
    size: 'sm',
    height: 36,
    paddingHorizontal: lightTheme.spacing.md,
    paddingVertical: 6,
    borderRadius: lightTheme.borderRadius.md,
    fontSize: 14,
    iconSize: 16,
  },
  {
    size: 'md',
    height: 48,
    paddingHorizontal: lightTheme.spacing.lg,
    paddingVertical: 8,
    borderRadius: lightTheme.borderRadius.lg,
    fontSize: 16,
    iconSize: 20,
  },
  {
    size: 'lg',
    height: 56,
    paddingHorizontal: lightTheme.spacing.xl,
    paddingVertical: 10,
    borderRadius: lightTheme.borderRadius.xl,
    fontSize: 17,
    iconSize: 22,
  },
] as const;

type Size = (typeof SIZES)[number]['size'];

const renderStyles = async (size: Size, style?: ViewStyle) => {
  const { getByTestId, getByText } = await render(
    <GlassButton
      label="I understand"
      size={size}
      icon="checkmark"
      style={style}
      onPress={() => {}}
      testID="btn"
    />
  );
  const label = getByText('I understand');
  return {
    container: StyleSheet.flatten(getByTestId('btn').props.style),
    // The label's host parent is the content row that carries the padding.
    content: StyleSheet.flatten(label.parent?.props.style),
    label: StyleSheet.flatten(label.props.style),
  };
};

describe('GlassButton opacity', () => {
  const props = { label: 'Send', onPress: jest.fn(), testID: 'btn' };
  const button = () => screen.getByTestId('btn');
  const opacity = () => StyleSheet.flatten(button().props.style).opacity;

  it('dims a disabled button to half opacity', async () => {
    await render(<GlassButton {...props} disabled />);

    expect(opacity()).toBe(0.5);
  });

  it('restores full resting opacity when enabled', async () => {
    const { rerender } = await render(<GlassButton {...props} disabled />);
    const disabled = opacity();

    await rerender(<GlassButton {...props} />);
    expect({ disabled, enabled: opacity() }).toEqual({
      disabled: 0.5,
      enabled: 1,
    });
  });

  it('dims a previously pressed button when it becomes disabled', async () => {
    const { rerender } = await render(<GlassButton {...props} />);
    expect(opacity()).toBe(1);

    await fireEvent(button(), 'pressIn');
    await rerender(<GlassButton {...props} />);
    expect(opacity()).toBe(0.85);

    await fireEvent(button(), 'pressOut');
    await rerender(<GlassButton {...props} disabled />);
    expect(opacity()).toBe(0.5);
  });

  it('keeps full opacity while loading and dims when only disabled', async () => {
    const { rerender } = await render(<GlassButton {...props} loading />);
    expect(opacity()).toBe(1);

    await rerender(<GlassButton {...props} loading disabled />);
    expect(opacity()).toBe(1);

    await rerender(<GlassButton {...props} disabled />);
    expect(opacity()).toBe(0.5);
  });
});

it.each(['Message', 'Explorer', 'Receive'])(
  'fits %s in a quick action without truncating',
  async (label) => {
    const view = await render(
      <GlassButton
        size="action"
        label={label}
        icon="send"
        onPress={jest.fn()}
      />
    );
    const text = view.getByText(label);
    expect(text.props.numberOfLines).toBe(1);
    expect(text.props.adjustsFontSizeToFit).toBe(true);
    expect(StyleSheet.flatten(text.props.style).flexShrink).toBe(1);
  }
);

describe('GlassButton layout', () => {
  // toStrictEqual: an extra key fails, even one set to undefined.
  describe.each([1, 0.85])('at font scale %s', (fontScale) => {
    beforeEach(() => {
      mockFontScale = fontScale;
    });

    it.each(SIZES)(
      '$size: the container styles are the fixed-height ones',
      async ({ size, height, borderRadius }) => {
        const { container } = await renderStyles(size);

        expect(container).toStrictEqual({
          overflow: 'visible',
          backgroundColor: lightTheme.colors.primary,
          ...lightTheme.glowShadows.md,
          position: 'relative',
          justifyContent: 'center',
          alignItems: 'center',
          height,
          borderRadius,
          borderColor: 'transparent',
          borderWidth: 0,
          opacity: 1,
          transform: [{ scale: 1 }],
        });
      }
    );

    it.each(SIZES)(
      '$size: the content row styles have no vertical padding',
      async ({ size, paddingHorizontal }) => {
        const { content } = await renderStyles(size);

        expect(content).toStrictEqual({
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1,
          paddingHorizontal,
        });
      }
    );

    it.each(SIZES)(
      '$size: the label styles have no flexShrink',
      async ({ size, fontSize }) => {
        const { label } = await renderStyles(size);

        expect(label).toStrictEqual({
          textAlign: 'center',
          fontSize,
          color: lightTheme.colors.buttonText,
          fontWeight: '600',
          letterSpacing: -0.018 * fontSize,
        });
      }
    );
  });

  describe('above the default text size', () => {
    it.each(SIZES)(
      '$size: sets minHeight, vertical padding and label flexShrink',
      async ({ size, height, paddingHorizontal, paddingVertical }) => {
        mockFontScale = 3.1;
        const { container, content, label } = await renderStyles(size);

        expect(container.minHeight).toBe(height);
        expect(container).not.toHaveProperty('height');
        expect(content.paddingHorizontal).toBe(paddingHorizontal);
        expect(content.paddingVertical).toBe(paddingVertical);
        expect(label.flexShrink).toBe(1);
        expect(label.textAlign).toBe('center');
      }
    );

    it.each(SIZES)(
      '$size: the padding plus an estimated one-line label is within minHeight at 1.1',
      async ({ size, height, fontSize, iconSize }) => {
        mockFontScale = 1.1;
        const { content } = await renderStyles(size);

        // Generous: the system fonts' line height is about 1.2x the font size.
        const lineHeight = Math.ceil(fontSize * mockFontScale * 1.3);
        const tallest = Math.max(lineHeight, iconSize);
        expect(
          tallest + 2 * (content.paddingVertical as number)
        ).toBeLessThanOrEqual(height);
      }
    );
  });

  describe('label fit', () => {
    const renderLabelProps = async (label: string) => {
      const { getByTestId } = await render(
        <GlassButton label={label} onPress={() => {}} testID="btn" />
      );
      // Found by host type, not text: text queries normalize whitespace.
      const texts = getByTestId('btn').queryAll((node) => node.type === 'Text');
      expect(texts).toHaveLength(1);
      return texts[0].props;
    };

    // 3.571 is React Native's multiplier for the largest iOS text size.
    describe.each([3.1, 3.571])('at font scale %s', (fontScale) => {
      it.each([
        ['one word', 'Explorer', 1],
        ['two words', 'I understand', 2],
        ['extra whitespace between words', 'I  \n understand', 2],
        ['leading and trailing whitespace', '  I understand ', 2],
        ['an empty label', '', 1],
        ['a whitespace-only label', '   ', 1],
      ])(
        '%s: fits the label to one line per word',
        async (_case, label, lines) => {
          mockFontScale = fontScale;
          const props = await renderLabelProps(label);

          expect(props.numberOfLines).toBe(lines);
          expect(props.adjustsFontSizeToFit).toBe(true);
        }
      );
    });

    it.each([1, 0.85])(
      'sets no line limit or font fitting at font scale %s',
      async (fontScale) => {
        mockFontScale = fontScale;
        const props = await renderLabelProps('I understand');

        expect(props.numberOfLines).toBeUndefined();
        expect(props.adjustsFontSizeToFit).toBeUndefined();
      }
    );
  });

  it.each([1, 3.1])(
    'keeps a caller-supplied height and sets no minHeight at font scale %s',
    async (fontScale) => {
      mockFontScale = fontScale;
      const { container } = await renderStyles('md', { height: 40 });

      expect(container.height).toBe(40);
      // A leftover minHeight of 48 would override the caller's 40 in layout.
      expect(container).not.toHaveProperty('minHeight');
    }
  );

  it('keeps the spinner in the loading state', async () => {
    const { getByTestId, queryByText, toJSON } = await render(
      <GlassButton label="Send" loading onPress={() => {}} testID="btn" />
    );

    expect(JSON.stringify(toJSON())).toContain('"type":"ActivityIndicator"');
    expect(queryByText('Send')).toBeNull();
    expect(StyleSheet.flatten(getByTestId('btn').props.style).height).toBe(48);
  });
});
