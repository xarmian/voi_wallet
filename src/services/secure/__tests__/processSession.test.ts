import { Platform } from 'react-native';

const nativeState = globalThis as typeof globalThis & {
  __voiProcessSessionId: unknown;
};

beforeEach(() => {
  nativeState.__voiProcessSessionId = 'test-process-id';
});

test('returns the native process id and validates missing, non-string, and empty ids', () => {
  const native = jest.requireActual(
    '../../../../modules/voi-process-session'
  ) as typeof import('../../../../modules/voi-process-session');
  const core =
    require('expo-modules-core') as typeof import('expo-modules-core');
  const spy = jest.spyOn(core, 'requireNativeModule');
  try {
    spy.mockReturnValueOnce({ id: 'native-id' } as never);
    expect(native.getNativeProcessSessionId()).toBe('native-id');
    spy.mockImplementationOnce(() => {
      throw new Error('missing native module');
    });
    expect(() => native.getNativeProcessSessionId()).toThrow(
      'missing native module'
    );
    for (const id of [42, '', null]) {
      spy.mockReturnValueOnce({ id } as never);
      expect(() => native.getNativeProcessSessionId()).toThrow();
    }
  } finally {
    spy.mockRestore();
  }
});

test('JS reload keeps the native id; a cold start changes it', () => {
  const first =
    require('../processSession') as typeof import('../processSession');
  expect(first.getProcessSessionId()).toBe('test-process-id');
  jest.resetModules();
  const reloaded =
    require('../processSession') as typeof import('../processSession');
  expect(reloaded.getProcessSessionId()).toBe('test-process-id');
  nativeState.__voiProcessSessionId = 'next-process-id';
  jest.resetModules();
  const coldStart =
    require('../processSession') as typeof import('../processSession');
  expect(coldStart.getProcessSessionId()).toBe('next-process-id');
});

test('the service fails closed for invalid native ids', () => {
  const session =
    require('../processSession') as typeof import('../processSession');
  for (const id of ['', 1, null]) {
    nativeState.__voiProcessSessionId = id;
    expect(() => session.getProcessSessionId()).toThrow();
  }
});

describe('forgetLink', () => {
  const LINK = 'wc:topic@1?bridge=https%3A%2F%2Fbridge.example&key=secret';
  const { forgetLink } = jest.requireActual(
    '../../../../modules/voi-process-session'
  ) as typeof import('../../../../modules/voi-process-session');
  const core =
    require('expo-modules-core') as typeof import('expo-modules-core');
  const native = { forgetLink: jest.fn() };
  let lookup: jest.SpyInstance;

  beforeEach(() => {
    native.forgetLink.mockReset();
    jest.replaceProperty(Platform, 'OS', 'android');
    lookup = jest
      .spyOn(core, 'requireOptionalNativeModule')
      .mockReturnValue(native);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('passes the link to the native module on Android', () => {
    forgetLink(LINK);
    expect(lookup).toHaveBeenCalledWith('VoiProcessSession');
    expect(native.forgetLink.mock.calls).toEqual([[LINK]]);
  });

  test.each(['ios', 'web'] as const)('does nothing on %s', (os) => {
    jest.replaceProperty(Platform, 'OS', os as typeof Platform.OS);
    forgetLink(LINK);
    expect(lookup).not.toHaveBeenCalled();
    expect(native.forgetLink).not.toHaveBeenCalled();
  });

  test('does nothing without the native module or its function', () => {
    for (const older of [null, { id: 'native-id' }]) {
      lookup.mockReturnValue(older);
      expect(() => forgetLink(LINK)).not.toThrow();
    }
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  test('a native failure is neither thrown nor logged', () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (level) => jest.spyOn(console, level).mockImplementation(() => {})
    );
    native.forgetLink.mockImplementation(() => {
      throw new Error(`failed for ${LINK}`);
    });
    expect(() => forgetLink(LINK)).not.toThrow();
    expect(native.forgetLink).toHaveBeenCalledTimes(1);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});

describe('takeStartLink', () => {
  const { takeStartLink } = jest.requireActual(
    '../../../../modules/voi-process-session'
  ) as typeof import('../../../../modules/voi-process-session');
  const core =
    require('expo-modules-core') as typeof import('expo-modules-core');
  const native = { takeStartLink: jest.fn() };
  let lookup: jest.SpyInstance;

  beforeEach(() => {
    native.takeStartLink.mockReset();
    jest.replaceProperty(Platform, 'OS', 'ios');
    lookup = jest
      .spyOn(core, 'requireOptionalNativeModule')
      .mockReturnValue(native);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each([true, false])('returns the native answer %s on iOS', (answer) => {
    native.takeStartLink.mockReturnValue(answer);
    expect(takeStartLink()).toBe(answer);
    expect(lookup).toHaveBeenCalledWith('VoiProcessSession');
    expect(native.takeStartLink.mock.calls).toEqual([[]]);
  });

  test.each(['android', 'web'] as const)(
    'returns true on %s without the native module',
    (os) => {
      jest.replaceProperty(Platform, 'OS', os as typeof Platform.OS);
      native.takeStartLink.mockReturnValue(false);
      expect(takeStartLink()).toBe(true);
      expect(lookup).not.toHaveBeenCalled();
    }
  );

  test('returns true when the native module or its function is missing', () => {
    for (const older of [null, { id: 'native-id' }]) {
      lookup.mockReturnValue(older);
      expect(takeStartLink()).toBe(true);
    }
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  test.each([undefined, null, 0, '', 'false'])(
    'returns true for the non-boolean answer %p',
    (answer) => {
      native.takeStartLink.mockReturnValue(answer);
      expect(takeStartLink()).toBe(true);
      expect(native.takeStartLink).toHaveBeenCalledTimes(1);
    }
  );

  test('returns true and logs nothing when the native side throws', () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (level) => jest.spyOn(console, level).mockImplementation(() => {})
    );
    const fail = () => {
      throw new Error('native failure');
    };
    native.takeStartLink.mockImplementation(fail);
    expect(takeStartLink()).toBe(true);
    expect(native.takeStartLink).toHaveBeenCalledTimes(1);
    lookup.mockImplementation(fail);
    expect(takeStartLink()).toBe(true);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});
