// The Falcon self-test runs synchronously on the JS thread, so it is started
// once, when the app is idle, and every caller awaits that one run. It starts
// when the post-quantum flag is on once settings load, and when the flag is
// turned on.

type ReadyModule = typeof import('../falconReady');
type TriggersModule = typeof import('../falconReadyTriggers');
type StoreModule = typeof import('@/store/experimentalStore');

const mockRunSelfTest = jest.fn();
const mockIsAvailable = jest.fn(() => true);
let mockStoredFlags: string | null = null;

jest.mock('../selfTest', () => ({
  runFalconSelfTest: () => mockRunSelfTest(),
}));
jest.mock('../falconKeys', () => ({
  isFalconAvailable: () => mockIsAvailable(),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => mockStoredFlags),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
  },
}));

type Idle = (callback: () => void, options?: { timeout: number }) => number;
const globalWithIdle = globalThis as { requestIdleCallback?: Idle };
const originalIdle = globalWithIdle.requestIdleCallback;
let idleCallbacks: (() => void)[] = [];

function load(): {
  ready: ReadyModule;
  triggers: TriggersModule;
  store: StoreModule;
} {
  let out!: {
    ready: ReadyModule;
    triggers: TriggersModule;
    store: StoreModule;
  };
  jest.isolateModules(() => {
    out = {
      ready: require('../falconReady'),
      triggers: require('../falconReadyTriggers'),
      store: require('@/store/experimentalStore'),
    };
  });
  return out;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function runIdle() {
  const pending = idleCallbacks;
  idleCallbacks = [];
  pending.forEach((cb) => cb());
}

beforeEach(() => {
  idleCallbacks = [];
  globalWithIdle.requestIdleCallback = jest.fn((callback: () => void) => {
    idleCallbacks.push(callback);
    return idleCallbacks.length;
  });
  mockRunSelfTest.mockReset();
  mockRunSelfTest.mockResolvedValue({ ok: true });
  mockIsAvailable.mockReset();
  mockIsAvailable.mockReturnValue(true);
  mockStoredFlags = null;
});

afterAll(() => {
  globalWithIdle.requestIdleCallback = originalIdle;
});

describe('falconReady', () => {
  it('starts one shared run, only once the app is idle', async () => {
    const { ready } = load();
    expect(ready.falconReadyState()).toBe('idle');

    const first = ready.startFalconSelfTest();
    const second = ready.startFalconSelfTest();
    expect(globalWithIdle.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(mockRunSelfTest).not.toHaveBeenCalled();
    expect(ready.falconReadyState()).toBe('pending');

    runIdle();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(mockRunSelfTest).toHaveBeenCalledTimes(1);
    expect(ready.falconReadyState()).toBe('ready');
  });

  it('whenFalconReady awaits the started run without starting another', async () => {
    const { ready } = load();
    void ready.startFalconSelfTest();
    const waiting = ready.whenFalconReady();
    runIdle();
    await expect(waiting).resolves.toBe(true);
    await expect(ready.whenFalconReady()).resolves.toBe(true);
    expect(globalWithIdle.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(mockRunSelfTest).toHaveBeenCalledTimes(1);
  });

  it('whenFalconReady starts the run itself when nothing has', async () => {
    const { ready } = load();
    const waiting = ready.whenFalconReady();
    expect(globalWithIdle.requestIdleCallback).toHaveBeenCalledTimes(1);
    runIdle();
    await expect(waiting).resolves.toBe(true);
  });

  it('resolves false, never rejects, when the device cannot use Falcon', async () => {
    const { ready } = load();
    mockRunSelfTest.mockResolvedValue({ ok: false });
    mockIsAvailable.mockReturnValue(false);
    const waiting = ready.whenFalconReady();
    runIdle();
    await expect(waiting).resolves.toBe(false);
    expect(ready.falconReadyState()).toBe('unavailable');
  });

  it('falls back to a timer where idle callbacks are missing', async () => {
    delete globalWithIdle.requestIdleCallback;
    const { ready } = load();
    await expect(ready.whenFalconReady()).resolves.toBe(true);
    expect(mockRunSelfTest).toHaveBeenCalledTimes(1);
  });
});

describe('falconReady triggers', () => {
  it('starts on hydration with the flag on', async () => {
    mockStoredFlags = JSON.stringify({
      state: { postQuantumEnabled: true },
      version: 0,
    });
    const { ready, triggers } = load();
    const uninstall = triggers.installFalconReadyTriggers();
    await flush();
    expect(ready.falconReadyState()).toBe('pending');
    runIdle();
    await flush();
    expect(mockRunSelfTest).toHaveBeenCalledTimes(1);
    uninstall();
  });

  it('does not start with the flag off', async () => {
    mockStoredFlags = JSON.stringify({
      state: { postQuantumEnabled: false },
      version: 0,
    });
    const { ready, triggers } = load();
    const uninstall = triggers.installFalconReadyTriggers();
    await flush();
    expect(ready.falconReadyState()).toBe('idle');
    expect(globalWithIdle.requestIdleCallback).not.toHaveBeenCalled();
    uninstall();
  });

  it('starts when the flag turns on', async () => {
    const { ready, triggers, store } = load();
    const uninstall = triggers.installFalconReadyTriggers();
    await flush();
    expect(ready.falconReadyState()).toBe('idle');
    store.useExperimentalStore.getState().setPostQuantumEnabled(true);
    expect(ready.falconReadyState()).toBe('pending');
    runIdle();
    await flush();
    expect(mockRunSelfTest).toHaveBeenCalledTimes(1);
    uninstall();
  });
});

describe('falconReady state for the UI', () => {
  it('tells subscribers when the run starts and when it settles', async () => {
    const { ready } = load();
    const listener = jest.fn();
    const unsubscribe = ready.subscribeFalconReadyState(listener);
    const run = ready.startFalconSelfTest();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(ready.falconReadyState()).toBe('pending');
    runIdle();
    await run;
    await flush();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(ready.falconReadyState()).toBe('ready');
    unsubscribe();
  });

  it('an unsubscribed listener hears nothing', async () => {
    const { ready } = load();
    const listener = jest.fn();
    ready.subscribeFalconReadyState(listener)();
    const run = ready.startFalconSelfTest();
    runIdle();
    await run;
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps the settled result, with its timings, for display', async () => {
    mockRunSelfTest.mockResolvedValue({ ok: true, keygenMs: 5, signMs: 2 });
    const { ready } = load();
    const run = ready.startFalconSelfTest();
    expect(ready.falconSelfTestResult()).toBeUndefined();
    runIdle();
    await run;
    expect(ready.falconSelfTestResult()).toEqual({
      ok: true,
      keygenMs: 5,
      signMs: 2,
    });
  });
});

describe('a wallet that holds a post-quantum account', () => {
  it('starts the run when one of its accounts is post-quantum', async () => {
    const { ready, triggers } = load();
    expect(
      triggers.startFalconSelfTestIfHeld([
        { type: 'standard' },
        { type: 'falcon' },
      ])
    ).toBe(true);
    expect(ready.falconReadyState()).toBe('pending');
    runIdle();
    await flush();
    expect(mockRunSelfTest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no wallet', undefined],
    ['no accounts', []],
    ['only ed25519 accounts', [{ type: 'standard' }, { type: 'watch' }]],
  ])('starts nothing for %s', (_name, accounts) => {
    const { ready, triggers } = load();
    expect(triggers.startFalconSelfTestIfHeld(accounts)).toBe(false);
    expect(ready.falconReadyState()).toBe('idle');
    expect(globalWithIdle.requestIdleCallback).not.toHaveBeenCalled();
  });
});
