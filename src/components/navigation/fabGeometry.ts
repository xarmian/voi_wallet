import {
  PILL_PADDING,
  TAB_BAR_CONTENT_HEIGHT,
  tabBarBottomSpacing,
} from './tabBarGeometry';

export const FAB_SIZE = 53;

/** Center the overlay on the pill's content row, above the bottom gap. */
export function fabBottomOffset(insetBottom: number): number {
  return (
    tabBarBottomSpacing(insetBottom) +
    PILL_PADDING +
    (TAB_BAR_CONTENT_HEIGHT - FAB_SIZE) / 2
  );
}

/** A menu card at the default text size: its width and height. */
const CARD_WIDTH = 160;
const CARD_HEIGHT = 52;
/** Between one card and the next. */
const CARD_GAP = 12;
/** From the button's centre to the first card's, at the default text size. */
const FIRST_CARD_OFFSET = 80;
/** Kept clear at the window's sides and above the top card. */
const SCREEN_MARGIN = 16;
/** A card's padding (8) and border (1), top and bottom. */
const CARD_CHROME = 18;
const CARD_ICON_SIZE = 32;
/** The label's font size; FABRadialMenu's label style uses it. */
export const FAB_MENU_LABEL_SIZE = 13;
/** A generous line height, as a multiple of the font size. */
const LABEL_LINE_HEIGHT = 1.35;

export interface FabMenuLayout {
  cardWidth: number;
  /** From the button's centre up to the first card's centre. */
  firstOffset: number;
  /** From one card's centre up to the next. */
  step: number;
  /** Limits the labels when the stack would otherwise not fit the window. */
  maxFontSizeMultiplier?: number;
}

/**
 * The size and spacing of the menu's cards. Above the default text size the
 * cards are wider, so the labels fit, and the step grows with a card's height,
 * so they never overlap. Where all of them would then not fit above the
 * button, the label size is limited so that they do.
 */
export function fabMenuLayout({
  fontScale,
  width,
  height,
  topInset,
  bottomInset,
  itemCount,
}: {
  fontScale: number;
  width: number;
  height: number;
  topInset: number;
  bottomInset: number;
  itemCount: number;
}): FabMenuLayout {
  const layoutFor = (cardHeight: number) => ({
    // The first card's lower edge stays where it is, however tall the card.
    firstOffset: FIRST_CARD_OFFSET + (cardHeight - CARD_HEIGHT) / 2,
    step: cardHeight + CARD_GAP,
  });
  if (fontScale <= 1)
    return { cardWidth: CARD_WIDTH, ...layoutFor(CARD_HEIGHT) };

  const lineHeight = FAB_MENU_LABEL_SIZE * LABEL_LINE_HEIGHT;
  const wanted = Math.max(
    CARD_HEIGHT,
    CARD_CHROME + Math.max(CARD_ICON_SIZE, lineHeight * fontScale)
  );
  // The stack's height is itemCount cards and the gaps between them, from the
  // first card's lower edge to the top card's upper edge.
  const room =
    height -
    topInset -
    SCREEN_MARGIN -
    (fabBottomOffset(bottomInset) + FAB_SIZE / 2) -
    (FIRST_CARD_OFFSET - CARD_HEIGHT / 2);
  const tallest = (room - (itemCount - 1) * CARD_GAP) / Math.max(1, itemCount);
  const cardHeight = Math.max(CARD_HEIGHT, Math.min(wanted, tallest));
  return {
    cardWidth: Math.min(CARD_WIDTH * fontScale, width - 2 * SCREEN_MARGIN),
    ...layoutFor(cardHeight),
    ...(cardHeight < wanted && {
      maxFontSizeMultiplier: (cardHeight - CARD_CHROME) / lineHeight,
    }),
  };
}
