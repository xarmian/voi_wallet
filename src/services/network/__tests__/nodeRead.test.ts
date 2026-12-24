import { boundedNodeRead, NODE_READ_TIMEOUT_MS } from '../nodeRead';

const TEXT = 'The network request timed out';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('is pending until the limit and rejects at it', async () => {
  expect(NODE_READ_TIMEOUT_MS).toBe(15_000);
  const settled = jest.fn();
  boundedNodeRead(new Promise<never>(() => {})).then(settled, settled);

  await jest.advanceTimersByTimeAsync(14_999);
  expect(settled).not.toHaveBeenCalled();

  await jest.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledTimes(1);
  const error = settled.mock.calls[0][0];
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toBe(TEXT);
  expect(jest.getTimerCount()).toBe(0);
});

it('passes a value through and leaves no timer', async () => {
  const request = new Promise<string>((resolve) =>
    setTimeout(() => resolve('answer'), 14_999)
  );
  const read = boundedNodeRead(request);
  await jest.advanceTimersByTimeAsync(14_999);
  await expect(read).resolves.toBe('answer');
  expect(jest.getTimerCount()).toBe(0);
});

it('passes a rejection through and leaves no timer', async () => {
  const failure = new Error('status 404');
  await expect(boundedNodeRead(Promise.reject(failure))).rejects.toBe(failure);
  expect(jest.getTimerCount()).toBe(0);
});
