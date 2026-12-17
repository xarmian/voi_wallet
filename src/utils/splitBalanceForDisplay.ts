// Currency formatting always emits two decimal digits. Read their separator
// from the localized result so a later settings change cannot split a cached
// amount at its grouping mark.
export function balanceDecimalSeparator(text: string): string {
  return text.match(/\p{Nd}([^\p{Nd}])\p{Nd}{2}[^\p{Nd}]*$/u)?.[1] ?? '';
}

export function splitBalanceForDisplay(
  text: string,
  decimalSeparator: string
): { whole: string; fraction: string } {
  const index = text.lastIndexOf(decimalSeparator);
  const whole = text.slice(0, index);
  const tail = text.slice(index + decimalSeparator.length);
  if (
    !decimalSeparator ||
    index < 1 ||
    !/^[\s\p{Sc}\p{Cf}+−-]*(?:[A-Z]{2,3}[\s\p{Sc}]*)?\p{Nd}+(?:[.,'’٬\s]\p{Nd}+)*$/u.test(
      whole
    ) ||
    !/^\p{Nd}+[\s\p{Cf}\p{Sc}]*(?:[A-Z]{2,3}[\s\p{Sc}\p{Cf}]*)?$/u.test(tail)
  ) {
    return { whole: text, fraction: '' };
  }
  return { whole, fraction: text.slice(index) };
}
