import { nextNumberedAccountLabel } from '../accountLabel';

describe('nextNumberedAccountLabel', () => {
  it('names the first account "Account 1"', () => {
    expect(nextNumberedAccountLabel([])).toBe('Account 1');
  });

  it('numbers after the existing accounts', () => {
    expect(nextNumberedAccountLabel(['Main Account', 'Savings'])).toBe(
      'Account 3'
    );
  });

  it('skips a number another account already uses as its label', () => {
    // Two accounts, one already named "Account 3": count + 1 would be 3.
    expect(nextNumberedAccountLabel(['Account 1', 'Account 3'])).toBe(
      'Account 4'
    );
  });

  it('skips every taken number in a run', () => {
    expect(
      nextNumberedAccountLabel(['Account 2', 'Account 3', 'Account 4'])
    ).toBe('Account 5');
  });

  it('compares labels trimmed and case-insensitively', () => {
    expect(nextNumberedAccountLabel(['  account 2 ', 'x'])).toBe('Account 3');
  });

  it('ignores missing labels but still counts their accounts', () => {
    expect(nextNumberedAccountLabel([undefined, null, ''])).toBe('Account 4');
  });

  it('never returns an epoch-style number', () => {
    expect(nextNumberedAccountLabel(['a', 'b'])).toMatch(/^Account \d{1,3}$/);
  });
});
