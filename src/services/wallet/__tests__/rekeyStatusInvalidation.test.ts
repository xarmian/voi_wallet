import { errorKind } from '@/utils/logRedaction';
import {
  getRekeyStatusEpoch,
  invalidateRekeyStatus,
  subscribeRekeyInvalidation,
} from '../rekeyStatusInvalidation';

afterEach(() => {
  jest.restoreAllMocks();
});

it('isolates a throwing listener and warns with only the error kind', () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const error = new TypeError('private listener details');
  const unsubscribeFirst = subscribeRekeyInvalidation(() => {
    throw error;
  });
  const second = jest.fn();
  const unsubscribeSecond = subscribeRekeyInvalidation(second);
  const before = getRekeyStatusEpoch();
  try {
    expect(() => invalidateRekeyStatus()).not.toThrow();
    expect(getRekeyStatusEpoch()).toBe(before + 1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls).toEqual([
      ['[rekeyStatusInvalidation] listener failed', errorKind(error)],
    ]);
  } finally {
    unsubscribeFirst();
    unsubscribeSecond();
  }
});
