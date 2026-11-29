/**
 * TASK-597: the JS side of the local VoiWipeCaches native module. A build
 * without the module still loads it; each call then rejects, so the wipe
 * reports that cache as not cleared.
 */
type WipeCaches = typeof import('../../../../modules/voi-wipe-caches');

const loadActual = () =>
  jest.requireActual('../../../../modules/voi-wipe-caches') as WipeCaches;

const core = require('expo-modules-core') as typeof import('expo-modules-core');

afterEach(() => {
  jest.restoreAllMocks();
});

test('without the native module: loading does not throw, and each call rejects', async () => {
  const lookup = jest
    .spyOn(core, 'requireOptionalNativeModule')
    .mockReturnValue(null);
  const native = loadActual();
  await expect(native.clearWebData()).rejects.toThrow(
    'VoiWipeCaches native module unavailable'
  );
  await expect(native.clearHttpCache()).rejects.toThrow(
    'VoiWipeCaches native module unavailable'
  );
  expect(lookup).toHaveBeenCalledWith('VoiWipeCaches');
});

test('with the native module: each call passes on its result, and only true counts as cleared', async () => {
  const clearWebData = jest.fn(async (): Promise<unknown> => true);
  const clearHttpCache = jest.fn(async (): Promise<unknown> => false);
  jest
    .spyOn(core, 'requireOptionalNativeModule')
    .mockReturnValue({ clearWebData, clearHttpCache });
  const native = loadActual();
  expect(await native.clearWebData()).toBe(true);
  expect(await native.clearHttpCache()).toBe(false);
  clearWebData.mockResolvedValueOnce(undefined);
  clearHttpCache.mockResolvedValueOnce('true');
  expect(await native.clearWebData()).toBe(false);
  expect(await native.clearHttpCache()).toBe(false);
  clearWebData.mockRejectedValueOnce(new Error('native failure'));
  await expect(native.clearWebData()).rejects.toThrow('native failure');
  expect(clearWebData).toHaveBeenCalledTimes(3);
  expect(clearHttpCache).toHaveBeenCalledTimes(2);
});
