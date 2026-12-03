/**
 * A Ledger error is a user rejection only by type or code, never by the words
 * in its message: a transport failure such as 'Connection cancelled' must stay
 * retryable.
 */

jest.mock('@/services/ledger/transport', () => ({
  __esModule: true,
  ledgerTransportService: {
    getConnectedDevice: jest.fn(() => null),
    getDevices: jest.fn(() => []),
  },
}));

import { toLedgerFriendlyError } from '@/services/ledger/errors';
import { LedgerAccountError, LedgerUserRejectedError } from '@/types/wallet';

describe('toLedgerFriendlyError rejection classification', () => {
  it.each([
    ['a plain Error', new Error('Connection cancelled')],
    [
      'a coded transport LedgerAccountError',
      new LedgerAccountError(
        'Ledger transport error: request denied',
        'LEDGER_TRANSPORT_ERROR'
      ),
    ],
    [
      'an uncoded LedgerAccountError',
      new LedgerAccountError('Operation refused by transport'),
    ],
  ])('rejection words in %s are not a user rejection', (_label, error) => {
    const friendly = toLedgerFriendlyError(error);
    expect(friendly.code).not.toBe('LEDGER_USER_REJECTED');
    expect(friendly.retryable).toBe(true);
    expect(friendly.original).toBe(error);
  });

  it.each([
    ['LedgerUserRejectedError', new LedgerUserRejectedError()],
    [
      'a LedgerAccountError coded LEDGER_USER_REJECTED',
      new LedgerAccountError('x', 'LEDGER_USER_REJECTED'),
    ],
  ])('%s is a user rejection', (_label, error) => {
    expect(toLedgerFriendlyError(error).code).toBe('LEDGER_USER_REJECTED');
  });
});
