/**
 * Geometry for the centre tab button (FABRadialMenu) — TASK-563.
 *
 * The button is an absolute overlay beside the Tab.Navigator, not a real tab
 * item, so it must be placed to match the tab bar by hand. The bar is
 * `TAB_BAR_CONTENT_HEIGHT + insets.bottom` tall: a content row holding the
 * tab icons, sitting on top of the bottom safe-area inset (home indicator on
 * iOS, system nav bar on Android edge-to-edge). Seating the button on that
 * row keeps it inside the bar on every inset.
 *
 * Kept pure so it is unit-testable without rendering — see the header comment
 * in fabMenuParams.ts.
 */

/**
 * Height of the tab bar's content row. Mirrors `TABBAR_HEIGHT_UIKIT` in
 * @react-navigation/bottom-tabs' BottomTabBar. That is the height bottom-tabs
 * uses in portrait with no custom `tabBarStyle.height`; the app is
 * portrait-only (app.config.js), so the compact landscape height never
 * applies. Update this if either assumption changes.
 */
export const TAB_BAR_CONTENT_HEIGHT = 49;

/**
 * Diameter of the centre button. It fits the content row with a visible gap
 * above and below (a full-height 48pt circle touches the bar's top edge and,
 * with no bottom inset, the screen edge), and it stays at the 44pt minimum
 * touch target.
 */
export const FAB_SIZE = 44;

/**
 * Distance from the screen bottom to the button's bottom edge, so the button
 * is vertically centred on the tab bar's content row above `insetBottom`.
 */
export function fabBottomOffset(insetBottom: number): number {
  return insetBottom + (TAB_BAR_CONTENT_HEIGHT - FAB_SIZE) / 2;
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
