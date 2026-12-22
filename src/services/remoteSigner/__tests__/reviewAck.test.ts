import type { RemoteSignerRequest } from '@/types/remoteSigner';
import * as lockCover from '@/utils/lockCover';
import {
  consumeReviewAck,
  mintReviewAck,
  resetReviewAckForTests,
} from '../reviewAck';

// The expo-crypto preset mock returns no value.
jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual('crypto').randomUUID(),
}));

const request = (): RemoteSignerRequest => ({
  v: 1,
  t: 'req',
  id: 'request-1',
  ts: 1,
  net: 'voi',
  gh: 'hash',
  txns: [
    { i: 0, b: 'AAAA', s: 'SENDER', a: 'AUTH' },
    { i: 1, b: 'BBBB', s: 'SENDER' },
  ],
});

beforeEach(() => {
  lockCover.resetCoverForTests();
  resetReviewAckForTests();
});
afterEach(() => {
  resetReviewAckForTests();
  lockCover.resetCoverForTests();
  jest.restoreAllMocks();
});

it('accepts an ack once for the request it was minted for', () => {
  const ack = mintReviewAck(request());
  // An equal copy is the same request: route params may be cloned.
  expect(consumeReviewAck(ack, request())).toBe(true);
  expect(consumeReviewAck(ack, request())).toBe(false);
});

it('refuses a missing or unknown ack and leaves the outstanding one usable', () => {
  expect(consumeReviewAck(undefined, request())).toBe(false);
  const ack = mintReviewAck(request());
  expect(consumeReviewAck(undefined, request())).toBe(false);
  expect(consumeReviewAck('', request())).toBe(false);
  expect(consumeReviewAck('made-up', request())).toBe(false);
  expect(consumeReviewAck(ack, request())).toBe(true);
});

it.each<[string, (changed: RemoteSignerRequest) => void]>([
  ['bytes', (r) => (r.txns[1].b = 'CCCC')],
  ['signer (s)', (r) => (r.txns[0].s = 'OTHER')],
  ['auth address (a)', (r) => (r.txns[0].a = 'OTHER')],
  ['added auth address (a)', (r) => (r.txns[1].a = 'OTHER')],
  ['fewer transactions', (r) => r.txns.pop()],
  ['more transactions', (r) => r.txns.push({ i: 2, b: 'CCCC', s: 'SENDER' })],
  ['request id', (r) => (r.id = 'request-2')],
])('refuses and spends the ack when the request differs: %s', (_, change) => {
  const ack = mintReviewAck(request());
  const changed = request();
  change(changed);
  expect(consumeReviewAck(ack, changed)).toBe(false);
  expect(consumeReviewAck(ack, request())).toBe(false);
});

it('refuses a request changed in place after the mint', () => {
  const reviewed = request();
  const ack = mintReviewAck(reviewed);
  reviewed.txns[0].b = 'CCCC';
  expect(consumeReviewAck(ack, reviewed)).toBe(false);
});

it('keeps only the newest ack, and each one differs', () => {
  const first = mintReviewAck(request());
  const second = mintReviewAck(request());
  expect(first).toEqual(expect.any(String));
  expect(second).not.toBe(first);
  expect(consumeReviewAck(first, request())).toBe(false);
  expect(consumeReviewAck(second, request())).toBe(true);
});

describe('locking the app', () => {
  it('clears the ack', () => {
    const ack = mintReviewAck(request());
    lockCover.setCovered(true);
    expect(consumeReviewAck(ack, request())).toBe(false);
  });

  it('leaves the ack cleared after the unlock', () => {
    const ack = mintReviewAck(request());
    lockCover.setCovered(true);
    lockCover.setCovered(false);
    expect(consumeReviewAck(ack, request())).toBe(false);
  });

  it('makes an ack minted while locked unusable, and clears the earlier one', () => {
    const earlier = mintReviewAck(request());
    // The cover comes up without notifying, so only the mint can clear it.
    const covered = jest.spyOn(lockCover, 'isCovered').mockReturnValue(true);
    const ack = mintReviewAck(request());
    expect(ack).toEqual(expect.any(String));
    expect(ack).not.toBe(earlier);
    expect(consumeReviewAck(ack, request())).toBe(false);
    covered.mockRestore();
    expect(consumeReviewAck(ack, request())).toBe(false);
    expect(consumeReviewAck(earlier, request())).toBe(false);
  });

  it('does not affect an ack minted after the unlock', () => {
    mintReviewAck(request());
    lockCover.setCovered(true);
    lockCover.setCovered(false);
    const ack = mintReviewAck(request());
    expect(consumeReviewAck(ack, request())).toBe(true);
  });

  it('is watched by one listener at most, and by none without an outstanding ack', () => {
    const live = new Set<() => void>();
    const subscribe = lockCover.subscribeCovered;
    jest.spyOn(lockCover, 'subscribeCovered').mockImplementation((listener) => {
      const unsubscribe = subscribe(listener);
      live.add(listener);
      return () => {
        live.delete(listener);
        unsubscribe();
      };
    });

    const first = mintReviewAck(request());
    expect(live.size).toBe(1);
    const second = mintReviewAck(request());
    expect(live.size).toBe(1);
    consumeReviewAck(first, request());
    expect(live.size).toBe(1);
    consumeReviewAck(second, request());
    expect(live.size).toBe(0);

    mintReviewAck(request());
    lockCover.setCovered(true);
    expect(live.size).toBe(0);
    mintReviewAck(request());
    expect(live.size).toBe(0);
    lockCover.setCovered(false);

    mintReviewAck(request());
    expect(live.size).toBe(1);
    resetReviewAckForTests();
    expect(live.size).toBe(0);
  });
});
