import { Alert } from 'react-native';
import { errorDetails, paymentError } from '../useGroupProposals';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

it.each([
  'Messaging request timed out: group signer',
  'Failed to get network parameters: suggested params timed out after 15000ms',
  'Network request failed',
  'Failed to fetch',
  'Network Error',
  'ECONNRESET',
  'ETIMEDOUT',
  'getaddrinfo ENOTFOUND mainnet-api.voi.nodely.dev',
  'EAI_AGAIN',
  'ENETUNREACH',
  'Unable to connect to the server',
  'The Internet connection appears to be offline.',
  "Couldn't check everyone's chat keys. Check your connection and try again. Nothing was sent.",
])('shows the connection alert for %s', (message) => {
  paymentError(Error(message));
  expect(Alert.alert).toHaveBeenCalledWith(
    'Group payment',
    'Check your connection and try again.'
  );
});

it.each([
  ['Wallet locked', 'Your wallet is locked. Unlock it and try again.'],
  [
    'Group signing key or history unavailable',
    "This group isn't ready on this device yet. Try again in a moment.",
  ],
  [
    'Group signing key changed',
    "Your signing key has changed, so you can't approve for this group yet.",
  ],
  ['Group changed', 'This proposal is no longer available.'],
  [
    "The group's key update is waiting for confirmation.",
    'Waiting for confirmation.',
  ],
])('shows the specific alert for %s', (message, copy) => {
  paymentError(Error(message));
  expect(Alert.alert).toHaveBeenCalledWith('Group payment', copy);
});

const prefix =
  'Something went wrong. Nothing was approved or sent.\n\nDetails: ';

it('shows the reason for an unrecognized payment error', () => {
  paymentError(Error('Sender account not found'));
  expect(Alert.alert).toHaveBeenCalledWith(
    'Group payment',
    prefix + 'Sender account not found'
  );
});

it('appends only the immediate, distinct Error cause message', () => {
  const cause = Error('Fee too low', { cause: Error('Nested details') });
  paymentError(Error('Submission failed', { cause }));
  expect(Alert.alert).toHaveBeenCalledWith(
    'Group payment',
    prefix + 'Submission failed (Fee too low)'
  );
  expect(errorDetails(Error('Failed', { cause: Error('Failed') }))).toBe(
    'Failed'
  );
  expect(errorDetails(Error('Failed', { cause: { message: 'Other' } }))).toBe(
    'Failed'
  );
});

it('limits the combined reason to 200 characters including the ellipsis', () => {
  const message = 'a'.repeat(195);
  expect(errorDetails(Error(message + '12345'))).toBe(message + '12345');
  paymentError(Error(message, { cause: Error('longer') }));
  expect(Alert.alert).toHaveBeenCalledWith(
    'Group payment',
    prefix + message + ' (...'
  );
});

it('uses only the message, a thrown string or the constructor name for non-Error throws', () => {
  class Failure {
    metadata = 'never display';
  }
  paymentError(new Failure());
  expect(Alert.alert).toHaveBeenCalledWith('Group payment', prefix + 'Failure');
  expect(errorDetails({ message: 'No account', stack: 'private' })).toBe(
    'No account'
  );
  expect(errorDetails(new TypeError())).toBe('TypeError');
  expect(errorDetails(null)).toBe('Unknown error');
  expect(errorDetails('Node refused')).toBe('Node refused');
  expect(errorDetails('')).toBe('Unknown error');
});
