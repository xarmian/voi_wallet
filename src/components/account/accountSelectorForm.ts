/**
 * The header's account selector has two forms. Full shows the account name
 * and the whole short address ("ABCDEF...WXYZ"); icon shows the avatar and
 * the chevron only. Which one depends on the width of the selector's slot,
 * which the header sizes from the row and never from the selector's content,
 * so switching forms can't change the measurement it was chosen from.
 */
export type AccountSelectorForm = 'full' | 'icon';

/** The slot's ceiling: the selector never takes more than this. */
export const ACCOUNT_SELECTOR_MAX_WIDTH = 200;

/** The icon form: padding 2x8, avatar 24, gap 4, chevron 14. The slot's floor. */
export const ACCOUNT_SELECTOR_ICON_WIDTH = 58;

/** The full form's fixed parts: padding 2x8, avatar 24, info margins 8+4, chevron 14. */
const FULL_CHROME_WIDTH = 66;

/** The short address: 13 monospace characters at 11 pt, about 0.6 em each. */
const SHORT_ADDRESS_TEXT_WIDTH = 86;

/** The width the full form needs to show the whole short address. */
export function fullAccountSelectorWidth(fontScale = 1): number {
  return FULL_CHROME_WIDTH + Math.ceil(SHORT_ADDRESS_TEXT_WIDTH * fontScale);
}

/**
 * Full when the slot holds the whole short address, else icon. Unmeasured
 * (null) shows the full form.
 */
export function accountSelectorFormFor(
  slotWidth: number | null,
  fontScale = 1
): AccountSelectorForm {
  if (slotWidth === null) return 'full';
  return slotWidth >= fullAccountSelectorWidth(fontScale) ? 'full' : 'icon';
}
