import { LedgerAccountError, LedgerUserRejectedError } from '@/types/wallet';
import { isUserRejection } from '../userRejection';

describe('isUserRejection', () => {
  it.each([
    'Transaction cancelled by user',
    'Transaction rejected on Ledger device',
    'Action rejected on Ledger device',
    'Ledger device rejected the request',
    'Signing cancelled',
    '  SIGNING CANCELLED  ',
  ])('accepts the known rejection message %p', (message) => {
    expect(isUserRejection(new Error(message))).toBe(true);
    expect(isUserRejection(message)).toBe(true);
  });

  it('accepts a LedgerUserRejectedError whatever its message', () => {
    expect(isUserRejection(new LedgerUserRejectedError())).toBe(true);
    expect(
      isUserRejection(new LedgerUserRejectedError('Device declined'))
    ).toBe(true);
  });

  it('accepts the rejection code when the prototype is lost', () => {
    const error = Object.assign(new Error('Device declined'), {
      code: 'LEDGER_USER_REJECTED',
    });
    expect(isUserRejection(error)).toBe(true);
    expect(
      isUserRejection(new LedgerAccountError('x', 'LEDGER_USER_REJECTED'))
    ).toBe(true);
  });

  it.each([
    'Rekey transaction failed: The account receiving signing authority has no key in this wallet. Rekey cancelled.',
    'The account receiving signing authority has no key in this wallet. Rekey cancelled.',
    'user cancelled the cancel',
    'Transaction cancelled by user, then retried',
    'Simulation rejected: logic eval error',
    'Request denied by node',
    'Request refused by node',
    'Connection cancelled',
    'Remote signing cancelled by user',
    '',
  ])('rejects a message that only contains rejection words: %p', (message) => {
    expect(isUserRejection(new Error(message))).toBe(false);
    expect(isUserRejection(message)).toBe(false);
  });

  it('rejects other Ledger error codes and non-errors', () => {
    expect(
      isUserRejection(new LedgerAccountError('rejected', 'LEDGER_APP_NOT_OPEN'))
    ).toBe(false);
    expect(isUserRejection(undefined)).toBe(false);
    expect(isUserRejection(null)).toBe(false);
    expect(isUserRejection(42)).toBe(false);
    expect(isUserRejection({ message: 42 })).toBe(false);
  });
});
