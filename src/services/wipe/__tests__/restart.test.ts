import { Platform } from 'react-native';
import { reloadAppAsync } from 'expo';
import { restartAfterWipe } from '../restart';
jest.mock('expo', () => ({ reloadAppAsync: jest.fn(async () => {}) }));
afterEach(() => jest.restoreAllMocks());
test('reload throw is logged, never thrown', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.mocked(reloadAppAsync).mockImplementationOnce(() => {
    throw new Error('reload unavailable');
  });
  await expect(restartAfterWipe()).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledWith(
    'Restart after Delete Everything failed:',
    'reload unavailable'
  );
});
test('web never reloads', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  await restartAfterWipe();
  expect(reloadAppAsync).not.toHaveBeenCalled();
});
test('concurrent calls share one reload promise', async () => {
  let finish!: () => void;
  jest.mocked(reloadAppAsync).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  const first = restartAfterWipe();
  const second = restartAfterWipe();
  expect(first).toBe(second);
  await Promise.resolve();
  expect(reloadAppAsync).toHaveBeenCalledTimes(1);
  expect(reloadAppAsync).toHaveBeenCalledWith('Delete Everything finished');
  finish();
  await Promise.all([first, second]);
});
