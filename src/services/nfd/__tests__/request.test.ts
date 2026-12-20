import { nfdGetJson } from '../request';

const url = 'https://example.com/nfd';
const timeoutMs = 1000;

afterEach(() => {
  jest.useRealTimers();
});

it('classifies a rejected fetch as a network error', async () => {
  const fetchImpl = jest.fn().mockRejectedValue(new Error('offline'));
  await expect(nfdGetJson(url, { timeoutMs, fetchImpl })).rejects.toMatchObject(
    { kind: 'network' }
  );
});

it('aborts a stalled response body at the original deadline', async () => {
  jest.useFakeTimers();
  const json = jest.fn(() => new Promise(() => {}));
  const fetchImpl = jest.fn().mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return { ok: true, status: 200, json };
  });
  const result = expect(
    nfdGetJson(url, { timeoutMs, fetchImpl })
  ).rejects.toMatchObject({ kind: 'timeout' });
  await jest.advanceTimersByTimeAsync(timeoutMs);
  await result;
  expect(json).toHaveBeenCalledTimes(1);
  expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
});
