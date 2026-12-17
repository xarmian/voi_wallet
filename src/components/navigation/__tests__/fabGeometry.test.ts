import { FAB_SIZE, fabBottomOffset, fabMenuLayout } from '../fabGeometry';
import {
  TAB_BAR_CONTENT_HEIGHT,
  PILL_PADDING,
  tabBarBottomSpacing,
} from '../tabBarGeometry';

const fabCentre = (inset: number) => fabBottomOffset(inset) + FAB_SIZE / 2;

describe('fabBottomOffset', () => {
  it('matches the floating pill geometry', () => {
    expect(TAB_BAR_CONTENT_HEIGHT).toBe(62);
    expect(PILL_PADDING).toBe(7);
    expect(FAB_SIZE).toBe(53);
    expect(FAB_SIZE).toBeGreaterThanOrEqual(44);
    expect(FAB_SIZE).toBeLessThanOrEqual(TAB_BAR_CONTENT_HEIGHT);
  });

  it.each([
    [0, 10],
    [8, 10],
    [10, 10],
    [34, 34],
    [48, 48],
  ])(
    'centers the compass in the content row at bottom inset %s',
    (inset, spacing) => {
      expect(tabBarBottomSpacing(inset)).toBe(spacing);
      expect(fabCentre(inset)).toBe(
        spacing + PILL_PADDING + TAB_BAR_CONTENT_HEIGHT / 2
      );
      expect(fabBottomOffset(inset)).toBeGreaterThanOrEqual(
        spacing + PILL_PADDING
      );
    }
  );
});

describe('fabMenuLayout', () => {
  const phone = {
    width: 402,
    height: 874,
    topInset: 62,
    bottomInset: 34,
    itemCount: 7,
  };
  const DEFAULT = { cardWidth: 160, firstOffset: 80, step: 64 };
  /** Tallest a card gets: padding and border, around the icon or the label. */
  const cardHeight = (scale: number) => 18 + Math.max(32, 13 * scale * 1.35);

  it.each([0.85, 1])(
    'is the fixed card and step at font scale %s',
    (fontScale) => {
      expect(fabMenuLayout({ ...phone, fontScale })).toStrictEqual(DEFAULT);
    }
  );

  it('widens the card with the text, up to a margin each side', () => {
    expect(
      fabMenuLayout({ ...phone, width: 411, fontScale: 2 }).cardWidth
    ).toBe(320);
    expect(fabMenuLayout({ ...phone, fontScale: 3.1 }).cardWidth).toBe(370);
  });

  it.each([
    ['a tall phone', phone],
    [
      'a short phone',
      { ...phone, width: 375, height: 667, topInset: 20, bottomInset: 0 },
    ],
  ])(
    'never overlaps cards and keeps every one on screen: %s',
    (_name, window) => {
      for (const fontScale of [1.118, 2, 3.1, 3.571]) {
        const layout = fabMenuLayout({ ...window, fontScale });
        const scale = Math.min(
          fontScale,
          layout.maxFontSizeMultiplier ?? Infinity
        );
        const height = cardHeight(scale);

        expect(layout.step).toBeGreaterThanOrEqual(height);
        // The lowest card clears the button below it.
        expect(layout.firstOffset - height / 2).toBeGreaterThan(FAB_SIZE / 2);
        const top =
          fabCentre(window.bottomInset) +
          layout.firstOffset +
          (window.itemCount - 1) * layout.step +
          height / 2;
        expect(top).toBeLessThanOrEqual(window.height - window.topInset);
      }
    }
  );

  it('limits the text only when the stack would not fit', () => {
    expect(
      fabMenuLayout({ ...phone, fontScale: 3.1 }).maxFontSizeMultiplier
    ).toBeUndefined();
    const short = { ...phone, height: 600, topInset: 20, bottomInset: 0 };
    const { maxFontSizeMultiplier } = fabMenuLayout({
      ...short,
      fontScale: 3.1,
    });
    expect(maxFontSizeMultiplier).toBeGreaterThan(1);
    expect(maxFontSizeMultiplier).toBeLessThan(3.1);
  });
});
