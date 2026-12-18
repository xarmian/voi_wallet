export const TAB_BAR_CONTENT_HEIGHT = 62;
export const TAB_LABEL_MAX_FONT_SIZE_MULTIPLIER = 1.3;
export const PILL_PADDING = 7;

export function tabBarBottomSpacing(insetBottom: number) {
  return Math.max(insetBottom, 10);
}

export function tabBarHeight(insetBottom: number) {
  return (
    TAB_BAR_CONTENT_HEIGHT + 2 * PILL_PADDING + tabBarBottomSpacing(insetBottom)
  );
}
