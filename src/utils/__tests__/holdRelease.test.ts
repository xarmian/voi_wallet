import { beginHold, holdReleased } from '../holdRelease';

const ends: (() => void)[] = [];
const begin = () => {
  const end = beginHold();
  ends.push(end);
  return end;
};
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const watch = (maxMs?: number) => {
  const resolved = jest.fn();
  void holdReleased(maxMs).then(resolved);
  return resolved;
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  ends.splice(0).forEach((end) => end());
  jest.useRealTimers();
});

it('resolves at once, with no timer, when no touch is registered', async () => {
  const resolved = watch();
  expect(jest.getTimerCount()).toBe(0);
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('waits for the touch to end and leaves no timer', async () => {
  const end = begin();
  const resolved = watch();
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(1);
  end();
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('waits for the last of two touches', async () => {
  const first = begin();
  const second = begin();
  const resolved = watch();
  first();
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  second();
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('ending one touch twice does not end another', async () => {
  const first = begin();
  const second = begin();
  first();
  first();
  const resolved = watch();
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  second();
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('stops waiting after 5 s and leaves no timer', async () => {
  begin();
  const resolved = watch();
  jest.advanceTimersByTime(4999);
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('takes another limit', async () => {
  begin();
  const resolved = watch(100);
  jest.advanceTimersByTime(99);
  await flush();
  expect(resolved).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  await flush();
  expect(resolved).toHaveBeenCalledTimes(1);
});

it('releases everyone who waits when the touch ends', async () => {
  const end = begin();
  const one = watch();
  const two = watch();
  await flush();
  expect(one).not.toHaveBeenCalled();
  expect(two).not.toHaveBeenCalled();
  end();
  await flush();
  expect(one).toHaveBeenCalledTimes(1);
  expect(two).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});
