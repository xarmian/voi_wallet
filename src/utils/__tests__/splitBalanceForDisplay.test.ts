import {
  balanceDecimalSeparator,
  splitBalanceForDisplay,
} from '../splitBalanceForDisplay';

it.each([
  ['$291.18', '.', '$291', '.18'],
  ['1.234,56 €', ',', '1.234', ',56 €'],
  ['<$0.01', '.', '<$0.01', ''],
  ['No price 1.50', '.', 'No price 1.50', ''],
  ['$291', '.', '$291', ''],
  ['', '.', '', ''],
])('splits %s at its decimal separator', (text, separator, whole, fraction) => {
  expect(splitBalanceForDisplay(text, separator)).toEqual({ whole, fraction });
});

it.each([
  ['$1,234.56', '.'],
  ['1.234,56 US$', ','],
  ['١٢٫٣٤ US$', '٫'],
])('uses the decimal mark already in %s', (text, separator) => {
  const mark = balanceDecimalSeparator(text);
  expect(mark).toBe(separator);
  expect(splitBalanceForDisplay(text, mark).fraction).toBe(
    text.slice(text.lastIndexOf(mark))
  );
});
