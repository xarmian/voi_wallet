/**
 * The header's account selector has two forms: full (name and the whole
 * short address) when its slot can hold the address, else icon only (avatar
 * and chevron). Never a stub of dots or one letter.
 */
import {
  ACCOUNT_SELECTOR_ICON_WIDTH,
  ACCOUNT_SELECTOR_MAX_WIDTH,
  accountSelectorFormFor,
  fullAccountSelectorWidth,
} from '../accountSelectorForm';

describe('accountSelectorFormFor', () => {
  it('shows the full form before the slot is measured', () => {
    expect(accountSelectorFormFor(null)).toBe('full');
  });

  it('needs room for the chrome and the whole short address', () => {
    // Padding 2x8, avatar 24, info margins 8+4, chevron 14 = 66; the
    // 13-character address at 11 pt monospace is about 86.
    expect(fullAccountSelectorWidth(1)).toBe(152);
  });

  it.each([
    [ACCOUNT_SELECTOR_MAX_WIDTH, 'full'],
    [152, 'full'],
    [151, 'icon'],
    // The Receive ALGO and Confirm Transaction slots at 411 dp.
    [89, 'icon'],
    [ACCOUNT_SELECTOR_ICON_WIDTH, 'icon'],
  ] as const)('a %d pt slot gets the %s form', (room, form) => {
    expect(accountSelectorFormFor(room)).toBe(form);
  });

  it('asks for more room when the system font is larger', () => {
    expect(fullAccountSelectorWidth(1.3)).toBeGreaterThan(152);
    expect(accountSelectorFormFor(160, 1.3)).toBe('icon');
    // Past the 200 pt ceiling the full form never fits.
    expect(accountSelectorFormFor(ACCOUNT_SELECTOR_MAX_WIDTH, 2)).toBe('icon');
  });

  it('the icon form fits the slot floor and the full form the ceiling', () => {
    expect(ACCOUNT_SELECTOR_ICON_WIDTH).toBe(58);
    expect(fullAccountSelectorWidth(1)).toBeLessThanOrEqual(
      ACCOUNT_SELECTOR_MAX_WIDTH
    );
  });
});
