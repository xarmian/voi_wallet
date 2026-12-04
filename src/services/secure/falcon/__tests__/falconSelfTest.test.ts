/**
 * The Falcon self-test gates availability: it runs once per process, passes
 * with the byte-exact backend, and leaves Falcon unavailable on any failure,
 * including a native module that cannot load. It never rejects and logs one
 * line with no key material.
 */
type SelfTestModule = typeof import('../selfTest');
type KeysModule = typeof import('../falconKeys');
type NativeModule = typeof import('@algorandfoundation/react-native-falcon');

const NATIVE = '@algorandfoundation/react-native-falcon';
const LOG_LINE =
  /^Falcon self-test: (passed \(keygen \d+ ms, sign \d+ ms\)|unavailable)$/;

/** Loads selfTest, falconKeys and the native mock from one fresh registry. */
async function fresh<T>(
  fn: (m: {
    selfTest: SelfTestModule;
    keys: KeysModule;
    native: NativeModule;
  }) => Promise<T>,
  setup?: (native: NativeModule) => void
): Promise<T> {
  let out!: T;
  await jest.isolateModulesAsync(async () => {
    const native = require(NATIVE) as NativeModule;
    setup?.(native);
    out = await fn({
      selfTest: require('../selfTest') as SelfTestModule,
      keys: require('../falconKeys') as KeysModule,
      native,
    });
  });
  return out;
}

function captureConsole() {
  const lines: string[] = [];
  const push = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  jest.spyOn(console, 'log').mockImplementation(push);
  jest.spyOn(console, 'warn').mockImplementation(push);
  jest.spyOn(console, 'error').mockImplementation(push);
  jest.spyOn(console, 'info').mockImplementation(push);
  jest.spyOn(console, 'debug').mockImplementation(push);
  return lines;
}

afterEach(() => {
  jest.dontMock(NATIVE);
  jest.restoreAllMocks();
});

it('passes with the backend and makes Falcon available', async () => {
  const lines = captureConsole();
  await fresh(async ({ selfTest, keys }) => {
    expect(keys.isFalconAvailable()).toBe(false);
    const r = await selfTest.runFalconSelfTest();
    expect(r.ok).toBe(true);
    expect(typeof r.keygenMs).toBe('number');
    expect(typeof r.signMs).toBe('number');
    expect(keys.isFalconAvailable()).toBe(true);
  });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(LOG_LINE);
  expect(lines[0]).toMatch(/^Falcon self-test: passed/);
});

it('fails, leaving Falcon unavailable, when keygen returns the wrong key', async () => {
  const lines = captureConsole();
  await fresh(
    async ({ selfTest, keys }) => {
      const r = await selfTest.runFalconSelfTest();
      expect(r.ok).toBe(false);
      expect(keys.isFalconAvailable()).toBe(false);
    },
    (native) => {
      const orig = native.falcon1024.generateKey;
      jest
        .spyOn(native.falcon1024, 'generateKey')
        .mockImplementation(() => orig(new Uint8Array(32).fill(9)));
    }
  );
  expect(lines).toEqual(['Falcon self-test: unavailable']);
});

it('fails when native verify accepts anything', async () => {
  captureConsole();
  await fresh(
    async ({ selfTest, keys }) => {
      expect((await selfTest.runFalconSelfTest()).ok).toBe(false);
      expect(keys.isFalconAvailable()).toBe(false);
    },
    (native) => {
      jest
        .spyOn(native.falcon1024, 'verifyCompressed')
        .mockImplementation(() => true);
    }
  );
});

it('fails without rejecting when keygen throws', async () => {
  captureConsole();
  await fresh(
    async ({ selfTest, keys }) => {
      await expect(selfTest.runFalconSelfTest()).resolves.toEqual({
        ok: false,
      });
      expect(keys.isFalconAvailable()).toBe(false);
    },
    (native) => {
      jest.spyOn(native.falcon1024, 'generateKey').mockImplementation(() => {
        throw new Error('native failure');
      });
    }
  );
});

it('runs once per process', async () => {
  captureConsole();
  await fresh(async ({ selfTest, native }) => {
    const spy = jest.spyOn(native.falcon1024, 'generateKey');
    const a = selfTest.runFalconSelfTest();
    const b = selfTest.runFalconSelfTest();
    expect(b).toBe(a);
    await a;
    const calls = spy.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    await selfTest.runFalconSelfTest();
    expect(selfTest.runFalconSelfTest()).toBe(a);
    expect(spy.mock.calls.length).toBe(calls);
  });
});

it('reports unavailable, without throwing, when the native module is missing', async () => {
  const lines = captureConsole();
  jest.doMock(NATIVE, () => {
    throw new Error('native module not linked');
  });
  await jest.isolateModulesAsync(async () => {
    const keys = require('../falconKeys') as KeysModule;
    const selfTest = require('../selfTest') as SelfTestModule;
    await expect(selfTest.runFalconSelfTest()).resolves.toEqual({ ok: false });
    expect(keys.isFalconAvailable()).toBe(false);
    expect(() =>
      keys.deriveFalcon(Uint8Array.from({ length: 32 }, (_, i) => i + 1))
    ).toThrow(keys.FalconUnavailableError);
  });
  expect(lines).toEqual(['Falcon self-test: unavailable']);
});
