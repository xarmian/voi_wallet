/**
 * SummaryRow layout under large text.
 *
 * The row is a label on the left and a value on the right. At the largest
 * accessibility text sizes the label kept its full width and only the value
 * gave way, down to one character per line ("0." / "0" / "1" / "4" / "A"...
 * for "Network fees 0.0014 ALGO"). Above the default text size the row now
 * wraps: a value that doesn't fit beside its label moves to its own line,
 * right-aligned, and wraps at words. At the default text size the row is
 * exactly as before.
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';

import { SummaryRow } from '../StakingFlowParts';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

// The module's hooks reach these services; SummaryRow doesn't use them.
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/reti/source', () => ({ retiSourceFor: () => null }));
jest.mock('@/services/reti/reads', () => ({}));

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

const LABEL = 'Network fees';
const VALUE = '0.0014 ALGO';
const NOTE = 'Included in the network fees';

const renderRow = async () => {
  const view = await render(
    <SummaryRow label={LABEL} value={VALUE} note={NOTE} />
  );
  const label = view.getByText(LABEL);
  const value = view.getByText(VALUE);
  // The label's host parent is the row; the value's is the value column.
  return {
    ...view,
    row: label.parent!,
    label: StyleSheet.flatten(label.props.style),
    valueColumn: StyleSheet.flatten(value.parent!.props.style),
    rowStyle: StyleSheet.flatten(label.parent!.props.style),
  };
};

afterEach(() => {
  mockFontScale = 1;
});

describe('SummaryRow layout', () => {
  describe('at the default text size', () => {
    it('keeps the label and value on one line, as before', async () => {
      const { rowStyle, label, valueColumn } = await renderRow();

      expect(rowStyle.flexDirection).toBe('row');
      expect(rowStyle.justifyContent).toBe('space-between');
      expect(rowStyle.gap).toBe(12);
      expect(rowStyle.flexWrap).toBeUndefined();
      // A long note must not make the label give up width either.
      expect(label.flexShrink).toBeUndefined();
      expect(valueColumn.flexShrink).toBe(1);
      expect(valueColumn.flexGrow).toBeUndefined();
      expect(valueColumn.alignItems).toBe('flex-end');
    });
  });

  describe('above the default text size', () => {
    beforeEach(() => {
      mockFontScale = 3.1;
    });

    it('wraps the row, so the value can move to its own line', async () => {
      const { rowStyle } = await renderRow();

      expect(rowStyle.flexDirection).toBe('row');
      expect(rowStyle.flexWrap).toBe('wrap');
      // Still 12 between label and value on one line; the wrapped value
      // sits close under its label, not a row's distance away.
      expect(rowStyle.gap).toBe(12);
      expect(rowStyle.rowGap).toBe(2);
    });

    it('lets a label wider than the row shrink and wrap', async () => {
      const { label } = await renderRow();

      expect(label.flexShrink).toBe(1);
    });

    it('lets the value column fill its line, right-aligned', async () => {
      const { valueColumn } = await renderRow();

      expect(valueColumn.flexGrow).toBe(1);
      expect(valueColumn.flexShrink).toBe(1);
      expect(valueColumn.alignItems).toBe('flex-end');
    });
  });

  it.each([
    [1, undefined, undefined],
    [1, 2, 2],
    [3.1, 2, undefined],
  ])(
    'at font scale %s, valueLines %s limits the value to %s lines',
    async (fontScale, valueLines, numberOfLines) => {
      mockFontScale = fontScale;
      const view = await render(
        <SummaryRow label={LABEL} value={VALUE} valueLines={valueLines} />
      );

      expect(view.getByText(VALUE).props.numberOfLines).toBe(numberOfLines);
    }
  );

  it.each([
    [false, 14],
    [true, 16],
  ])(
    'caps enlarged text where a long amount would split (strong %s)',
    async (strong, fontSize) => {
      const amount = '1,416,154.646631';
      const multiplierAt = async (fontScale: number) => {
        mockFontScale = fontScale;
        const view = await render(
          <SummaryRow label={LABEL} value={`${amount} ALGO`} strong={strong} />
        );
        const { props } = view.getByText(`${amount} ALGO`);
        await view.unmount();
        return props.maxFontSizeMultiplier;
      };

      expect(await multiplierAt(1)).toBeUndefined();
      // The card's content is the window less 16 on each side, twice.
      expect(await multiplierAt(3.1)).toBeCloseTo(
        (390 - 64) / (amount.length * fontSize * 0.62)
      );
    }
  );

  it.each([1, 3.1])(
    'is one accessible element with the same label (font scale %s)',
    async (fontScale) => {
      mockFontScale = fontScale;
      const { row } = await renderRow();

      expect(row.props.accessible).toBe(true);
      expect(row.props.accessibilityLabel).toBe(`${LABEL}: ${VALUE}, ${NOTE}`);
    }
  );
});
