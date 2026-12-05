import { UserActivitySignal } from '@/services/secure/userActivity';

afterEach(() => {
  UserActivitySignal.resetForTests();
});

it('passes a touch to the listener, at most once per 10 s', () => {
  const listener = jest.fn();
  const unregister = UserActivitySignal.setListener(listener);

  UserActivitySignal.report(1_000);
  UserActivitySignal.report(5_000);
  UserActivitySignal.report(10_999);
  expect(listener).toHaveBeenCalledTimes(1);

  UserActivitySignal.report(11_000);
  expect(listener).toHaveBeenCalledTimes(2);
  unregister();
});

it('reports nothing once the listener is unregistered', () => {
  const listener = jest.fn();
  UserActivitySignal.setListener(listener)();
  UserActivitySignal.report(1_000);
  expect(listener).not.toHaveBeenCalled();
});

it('an old unregister leaves a newer listener in place', () => {
  const first = jest.fn();
  const second = jest.fn();
  const unregisterFirst = UserActivitySignal.setListener(first);
  const unregisterSecond = UserActivitySignal.setListener(second);
  unregisterFirst();
  UserActivitySignal.report(1_000);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
  unregisterSecond();
});
