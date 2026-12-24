/**
 * TASK-180 (F-24) — Ledger transport lazy-init + connect-scoped health
 * monitoring.
 *
 * These tests pin the perf/lifecycle contract, NOT hardware behavior:
 *   (a) Boot: with NO persisted Ledger devices the transport does not initialize
 *       — no 15s health-check interval starts and the heavy BLE/HID transport
 *       modules are never eagerly evaluated. With persisted devices, boot init
 *       loads their metadata into getDevices() (for rekey/signing consumers)
 *       WITHOUT evaluating the transport modules or starting the interval.
 *   (b) Health monitoring starts only on a successful connect() and stops on
 *       BOTH the explicit disconnect() path and the transport 'disconnect' event
 *       — a CONNECTED transport is never left unmonitored, a disconnected one
 *       never keeps the interval alive.
 *   (c) The 5s APDU race timeout is cleared once the race settles (APDU win),
 *       so no stray self-expiring timer is leaked per check.
 *
 * CLAUDE.md (key/signing surface): no key material is involved here — the only
 * mocked surface is the two Ledger transport leaves (so their native ble-plx /
 * HID deps never enter the jest graph) and AsyncStorage. Real hardware BLE/USB
 * paths are out of scope (verified on-device — HT).
 */

import { Buffer } from 'buffer';

// --- The two Ledger transport leaves. Mocking them keeps react-native-ble-plx
// + rxjs and the HID native module out of the jest module graph AND lets us
// count how many times each is evaluated (the factory runs on first require,
// i.e. the first dynamic import() the code under test performs). ----------------
const mockBleTransport = {
  isSupported: jest.fn().mockResolvedValue(true),
  listen: jest.fn(),
  open: jest.fn(),
};
const mockHidTransport = {
  isSupported: jest.fn().mockResolvedValue(true),
  listen: jest.fn(),
  open: jest.fn(),
};
const mockBleEval = { count: 0 };
const mockHidEval = { count: 0 };

jest.mock('@ledgerhq/react-native-hw-transport-ble', () => {
  mockBleEval.count += 1;
  return { __esModule: true, default: mockBleTransport };
});
jest.mock('@ledgerhq/react-native-hid', () => {
  mockHidEval.count += 1;
  return { __esModule: true, default: mockHidTransport };
});

// AsyncStorage — force the community jest mock so the storage layer resolves.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { LedgerTransportService } from '../transport';
import { ledgerDeviceStorage } from '../storage';
import type { PersistedLedgerDevice } from '../storage';
import { LedgerDeviceNotConnectedError } from '@/types/wallet';

// A single persisted USB device. USB is used for the connect() tests because it
// takes the direct openUsbTransport path (no BLE discovery / waitForDevice), so
// connect() resolves deterministically from an in-memory record.
const USB_DEVICE_ID = '1:2';
const persistedUsbDevice: PersistedLedgerDevice = {
  id: USB_DEVICE_ID,
  name: 'Ledger USB',
  type: 'usb',
  vendorId: 1,
  productId: 2,
  lastSeen: new Date('2026-07-20T00:00:00.000Z').toISOString(),
};

/** A fake opened transport with the event/close/send surface the service uses. */
function makeFakeTransport() {
  return {
    on: jest.fn(),
    off: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
    send: jest.fn().mockResolvedValue(Buffer.from([0x90, 0x00])),
  };
}

/** Pull the 'disconnect' handler the service registered via transport.on(). */
function getDisconnectHandler(
  fakeTransport: ReturnType<typeof makeFakeTransport>
): () => void {
  const call = fakeTransport.on.mock.calls.find((c) => c[0] === 'disconnect');
  if (!call) {
    throw new Error('service did not register a disconnect handler');
  }
  return call[1] as () => void;
}

let service: LedgerTransportService;

beforeEach(() => {
  jest.useFakeTimers();
  // Fresh singleton per test so private lifecycle state never leaks across.
  (LedgerTransportService as unknown as { instance?: unknown }).instance =
    undefined;
  service = LedgerTransportService.getInstance();

  mockBleEval.count = 0;
  mockHidEval.count = 0;
  mockBleTransport.open.mockReset();
  mockHidTransport.open.mockReset();

  // Storage is stubbed at the instance level so no test touches AsyncStorage
  // directly; each test sets loadDevices/hasPersistedDevices as needed.
  jest.spyOn(ledgerDeviceStorage, 'saveDevice').mockResolvedValue(undefined);
  jest
    .spyOn(ledgerDeviceStorage, 'updateLastConnected')
    .mockResolvedValue(undefined);

  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  service.stopConnectionHealthMonitoring();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ===========================================================================
// (a) Boot-time gate: no interval, no eager transport-module evaluation
// ===========================================================================

describe('boot-time initialization gate (F-24)', () => {
  it('does NOT init, start the interval, or evaluate transport modules when no device is persisted', async () => {
    jest
      .spyOn(ledgerDeviceStorage, 'hasPersistedDevices')
      .mockResolvedValue(false);
    const loadSpy = jest.spyOn(ledgerDeviceStorage, 'loadDevices');
    const bleBefore = mockBleEval.count;
    const hidBefore = mockHidEval.count;

    const didInit = await service.initializeIfPersistedDevices({
      enableBle: true,
      enableUsb: true,
    });

    expect(didInit).toBe(false);
    // No populate read ran and the map stayed empty (nothing to load).
    expect(loadSpy).not.toHaveBeenCalled();
    expect(service.getDevices()).toEqual([]);
    // The permanent 15s health-check interval is NOT started at boot.
    expect(service.isHealthMonitoringActive()).toBe(false);
    // The heavy BLE/HID modules were never dynamically imported.
    expect(mockBleEval.count).toBe(bleBefore);
    expect(mockHidEval.count).toBe(hidBefore);
  });

  it('with a persisted device, boot init loads metadata for getDevices() WITHOUT evaluating transport modules or starting the interval', async () => {
    jest
      .spyOn(ledgerDeviceStorage, 'hasPersistedDevices')
      .mockResolvedValue(true);
    jest
      .spyOn(ledgerDeviceStorage, 'loadDevices')
      .mockResolvedValue([persistedUsbDevice]);
    const bleBefore = mockBleEval.count;
    const hidBefore = mockHidEval.count;

    const didInit = await service.initializeIfPersistedDevices({
      enableBle: true,
      enableUsb: true,
    });

    expect(didInit).toBe(true);
    // Persisted-device metadata is available to getDevices() consumers
    // (rekey/signing via keyManager) BEFORE any discovery/connect happens.
    const devices = service.getDevices();
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      id: USB_DEVICE_ID,
      type: 'usb',
      connected: false,
    });
    // Loading metadata must NOT pull in ble-plx/rxjs or the HID native module.
    expect(mockBleEval.count).toBe(bleBefore);
    expect(mockHidEval.count).toBe(hidBefore);
    // Still no interval — monitoring is scoped to a live connection, not boot.
    expect(service.isHealthMonitoringActive()).toBe(false);
  });

  it('initialize() itself never starts the health-check interval', async () => {
    jest
      .spyOn(ledgerDeviceStorage, 'loadDevices')
      .mockResolvedValue([persistedUsbDevice]);

    await service.initialize({ enableBle: true, enableUsb: true });

    expect(service.isHealthMonitoringActive()).toBe(false);
  });
});

// ===========================================================================
// (b) Health monitoring: starts on connect, stops on BOTH disconnect paths
// ===========================================================================

describe('connect-scoped health monitoring (F-24)', () => {
  async function connectUsb() {
    jest
      .spyOn(ledgerDeviceStorage, 'loadDevices')
      .mockResolvedValue([persistedUsbDevice]);
    await service.initialize({ enableBle: true, enableUsb: true });

    const fakeTransport = makeFakeTransport();
    mockHidTransport.open.mockResolvedValue(fakeTransport);

    const transport = await service.connect(USB_DEVICE_ID, {
      transportType: 'usb',
    });
    expect(transport).toBe(fakeTransport);
    return fakeTransport;
  }

  it('starts monitoring only after a successful connect() (and evaluates only the HID module)', async () => {
    expect(service.isHealthMonitoringActive()).toBe(false);

    await connectUsb();

    // A CONNECTED transport is monitored.
    expect(service.isHealthMonitoringActive()).toBe(true);
    // USB connect must not drag in the BLE module.
    expect(mockBleEval.count).toBe(0);
    expect(mockHidEval.count).toBe(1);
  });

  it('stops monitoring on the explicit disconnect() path', async () => {
    const fakeTransport = await connectUsb();
    expect(service.isHealthMonitoringActive()).toBe(true);

    await service.disconnect();

    expect(fakeTransport.close).toHaveBeenCalled();
    expect(service.isHealthMonitoringActive()).toBe(false);
  });

  it('stops monitoring on the transport-initiated disconnect event', async () => {
    const fakeTransport = await connectUsb();
    expect(service.isHealthMonitoringActive()).toBe(true);

    // Simulate the transport firing its own 'disconnect' (cable pulled / BLE drop).
    const handler = getDisconnectHandler(fakeTransport);
    handler();

    expect(service.isHealthMonitoringActive()).toBe(false);
  });
});

// ===========================================================================
// (c) The 5s APDU race timeout is cleared when the APDU wins
// ===========================================================================

describe('checkConnectionHealth race-timer cleanup (F-24)', () => {
  it('clears the 5s timeout once the APDU wins the race (no leaked timer)', async () => {
    const send = jest.fn().mockResolvedValue(Buffer.from([0x90, 0x00]));
    // Drive checkConnectionHealth directly with a connected transport.
    (
      service as unknown as {
        currentTransport: unknown;
        currentDeviceId: string;
      }
    ).currentTransport = { send };
    (service as unknown as { currentDeviceId: string }).currentDeviceId = 'dev';

    // No timers pending before the check.
    expect(jest.getTimerCount()).toBe(0);

    await (
      service as unknown as { checkConnectionHealth: () => Promise<void> }
    ).checkConnectionHealth();

    // The APDU resolved and won the race; the 5s timeout must be cleared, so no
    // self-expiring timer is left behind. (Before the fix this would be 1.)
    expect(send).toHaveBeenCalledWith(0xb0, 0x01, 0x00, 0x00);
    expect(jest.getTimerCount()).toBe(0);
  });
});

// ===========================================================================
// (d) Involuntary teardown: detach the disconnect listener AND close the
//     orphaned transport (TASK-216 — follow-up to F-24).
//
// The three INVOLUNTARY null-out paths (BLE 'remove', USB 'remove', health-
// check auto-disconnect) used to clear currentTransport + stop monitoring but
// left currentDisconnectHandler attached to, and never close()d, the now-dead
// transport — a dangling-listener + unclosed-transport leak. All three now
// route through releaseTransport(), mirroring the explicit disconnect() path.
// ===========================================================================

describe('involuntary transport teardown (TASK-216)', () => {
  /**
   * Put the service into a "connected" state around `fakeTransport` without
   * driving a full connect(): set the private current* fields + a disconnect
   * handler and start monitoring, exactly as a live connection would. Returns
   * the handler so a test can assert it gets detached.
   */
  function primeConnected(
    fakeTransport: ReturnType<typeof makeFakeTransport>,
    deviceId: string
  ): () => void {
    const handler = jest.fn();
    const s = service as unknown as {
      currentTransport: unknown;
      currentDeviceId: string;
      currentDisconnectHandler: (() => void) | null;
    };
    s.currentTransport = fakeTransport;
    s.currentDeviceId = deviceId;
    s.currentDisconnectHandler = handler;
    // Emitted teardown errors would otherwise go unobserved.
    service.on('error', () => {});
    service.startConnectionHealthMonitoring();
    expect(service.isHealthMonitoringActive()).toBe(true);
    return handler;
  }

  function assertTornDown(
    fakeTransport: ReturnType<typeof makeFakeTransport>,
    handler: () => void
  ) {
    // Listener detached from the dead transport…
    expect(fakeTransport.off).toHaveBeenCalledWith('disconnect', handler);
    // …transport closed…
    expect(fakeTransport.close).toHaveBeenCalledTimes(1);
    // …monitoring stopped and references dropped.
    expect(service.isHealthMonitoringActive()).toBe(false);
    const s = service as unknown as {
      currentTransport: unknown;
      currentDisconnectHandler: unknown;
    };
    expect(s.currentTransport).toBeNull();
    expect(s.currentDisconnectHandler).toBeNull();
  }

  it('health-check auto-disconnect detaches the listener AND closes the transport', async () => {
    const fakeTransport = makeFakeTransport();
    // A "serious" error string routes checkConnectionHealth into the
    // auto-disconnect branch (matched on 'disconnected').
    fakeTransport.send = jest
      .fn()
      .mockRejectedValue(new Error('device disconnected'));
    const handler = primeConnected(fakeTransport, 'dev');

    await (
      service as unknown as { checkConnectionHealth: () => Promise<void> }
    ).checkConnectionHealth();
    // close() is dispatched on a microtask (fire-and-forget); flush it.
    await Promise.resolve();

    assertTornDown(fakeTransport, handler);
  });

  it('USB discovery "remove" of the connected device detaches the listener AND closes the transport', async () => {
    let usbObserver: { next: (e: unknown) => void } | undefined;
    mockHidTransport.listen.mockImplementation((obs: any) => {
      usbObserver = obs;
      return { unsubscribe: jest.fn() };
    });

    await service.startDiscovery({ ble: false, usb: true });
    expect(usbObserver).toBeDefined();

    const fakeTransport = makeFakeTransport();
    const handler = primeConnected(fakeTransport, USB_DEVICE_ID);
    const disconnected: (string | undefined)[] = [];
    service.on('disconnected', (info) =>
      disconnected.push('id' in info ? info.id : undefined)
    );

    // The connected USB device is unplugged mid-discovery.
    usbObserver!.next({
      type: 'remove',
      descriptor: { vendorId: 1, productId: 2 },
    });
    // close() is invoked synchronously; flush the fire-and-forget promise.
    await Promise.resolve();

    assertTornDown(fakeTransport, handler);
    // Removing the connected device signals a disconnect, not just removal.
    expect(disconnected).toContain(USB_DEVICE_ID);
  });

  it('BLE discovery "remove" of the connected device detaches the listener AND closes the transport', async () => {
    // BLE discovery gates on runtime permissions; grant them for the test.
    jest
      .spyOn(
        service as unknown as {
          ensureBlePermissions: () => Promise<boolean>;
        },
        'ensureBlePermissions'
      )
      .mockResolvedValue(true);
    let bleObserver: { next: (e: unknown) => void } | undefined;
    mockBleTransport.listen.mockImplementation((obs: any) => {
      bleObserver = obs;
      return { unsubscribe: jest.fn() };
    });

    await service.startDiscovery({ ble: true, usb: false });
    expect(bleObserver).toBeDefined();

    const BLE_ID = 'ble-device-1';
    const fakeTransport = makeFakeTransport();
    const handler = primeConnected(fakeTransport, BLE_ID);
    const disconnected: (string | undefined)[] = [];
    service.on('disconnected', (info) =>
      disconnected.push('id' in info ? info.id : undefined)
    );

    // The connected BLE device drops out of range mid-discovery.
    bleObserver!.next({ type: 'remove', descriptor: { id: BLE_ID } });
    await Promise.resolve();

    assertTornDown(fakeTransport, handler);
    // Removing the connected device signals a disconnect, not just removal.
    expect(disconnected).toContain(BLE_ID);
  });

  it('teardown is idempotent — a second involuntary path racing the same transport does not double-close', async () => {
    const fakeTransport = makeFakeTransport();
    const handler = primeConnected(fakeTransport, USB_DEVICE_ID);

    // Two teardown paths land on the SAME transport before the first close()
    // settles (e.g. a health-check auto-disconnect while a USB 'remove' fires).
    // The first claims it; the second must see it already claimed and no-op.
    const releaseTransport = (t: unknown) =>
      (
        service as unknown as {
          releaseTransport: (t: unknown) => Promise<void>;
        }
      ).releaseTransport(t);
    await Promise.all([
      releaseTransport(fakeTransport),
      releaseTransport(fakeTransport),
    ]);

    // Exactly one close() + one detach despite two teardown calls.
    expect(fakeTransport.close).toHaveBeenCalledTimes(1);
    expect(fakeTransport.off).toHaveBeenCalledTimes(1);
    expect(fakeTransport.off).toHaveBeenCalledWith('disconnect', handler);
  });

  it('a stale health-check failure does not tear down a successor transport', async () => {
    const oldTransport = makeFakeTransport();
    oldTransport.send = jest
      .fn()
      .mockRejectedValue(new Error('device disconnected'));
    primeConnected(oldTransport, 'old-dev');
    const disconnected: (string | undefined)[] = [];
    service.on('disconnected', (info) =>
      disconnected.push('id' in info ? info.id : undefined)
    );

    // Probe starts against oldTransport, then suspends at the APDU await.
    const check = (
      service as unknown as { checkConnectionHealth: () => Promise<void> }
    ).checkConnectionHealth();

    // A successor connects and takes over currentTransport while the (already
    // doomed) probe of oldTransport is still in flight.
    const newTransport = makeFakeTransport();
    const s = service as unknown as {
      currentTransport: unknown;
      currentDeviceId: string;
      currentDisconnectHandler: (() => void) | null;
    };
    s.currentTransport = newTransport;
    s.currentDeviceId = 'new-dev';
    s.currentDisconnectHandler = jest.fn();

    await check;
    await Promise.resolve();

    // The stale failure tears down oldTransport (it's no longer current, so
    // releaseTransport no-ops) — the successor must be left fully intact.
    expect(newTransport.close).not.toHaveBeenCalled();
    expect(newTransport.off).not.toHaveBeenCalled();
    expect(s.currentTransport).toBe(newTransport);
    expect(s.currentDeviceId).toBe('new-dev');
    // The stale health-check loser stays silent — it did not claim the
    // transport, so it re-marks nothing (in real code the successor takeover
    // via connect()->disconnect() is what marks the old device). The live
    // successor is never marked.
    expect(disconnected).not.toContain('new-dev');
  });

  it('a discovery remove during an in-flight health check emits disconnected exactly once', async () => {
    let usbObserver: { next: (e: unknown) => void } | undefined;
    mockHidTransport.listen.mockImplementation((obs: any) => {
      usbObserver = obs;
      return { unsubscribe: jest.fn() };
    });
    await service.startDiscovery({ ble: false, usb: true });

    const fakeTransport = makeFakeTransport();
    fakeTransport.send = jest
      .fn()
      .mockRejectedValue(new Error('device disconnected'));
    primeConnected(fakeTransport, USB_DEVICE_ID);
    const disconnected: (string | undefined)[] = [];
    service.on('disconnected', (info) =>
      disconnected.push('id' in info ? info.id : undefined)
    );

    // Health check starts probing the device, then suspends at the APDU await.
    const check = (
      service as unknown as { checkConnectionHealth: () => Promise<void> }
    ).checkConnectionHealth();

    // The device is unplugged mid-probe: the discovery 'remove' claims + marks
    // it. The subsequent stale health-check failure must NOT re-mark it.
    usbObserver!.next({
      type: 'remove',
      descriptor: { vendorId: 1, productId: 2 },
    });
    await check;
    await Promise.resolve();

    expect(disconnected.filter((id) => id === USB_DEVICE_ID)).toHaveLength(1);
  });

  it('disconnect() does not mark a device disconnected if a successor reconnects it during close()', async () => {
    const oldTransport = makeFakeTransport();
    let resolveClose: (() => void) | undefined;
    oldTransport.close = jest.fn(
      () => new Promise<void>((r) => (resolveClose = r))
    );
    primeConnected(oldTransport, USB_DEVICE_ID);
    const markSpy = jest.spyOn(
      service as unknown as {
        markDeviceDisconnected: (id: string) => void;
      },
      'markDeviceDisconnected'
    );

    // releaseTransport clears state synchronously, then disconnect() awaits the
    // (hanging) close(). Flush the microtask that actually invokes close().
    const disconnecting = service.disconnect();
    await Promise.resolve();
    expect(resolveClose).toBeDefined();

    // A successor reconnects the SAME device while close() is still pending.
    const s = service as unknown as {
      currentTransport: unknown;
      currentDeviceId: string;
    };
    s.currentTransport = makeFakeTransport();
    s.currentDeviceId = USB_DEVICE_ID;

    resolveClose!();
    await disconnecting;

    // The stale teardown must NOT flag the reconnected device disconnected.
    expect(markSpy).not.toHaveBeenCalled();
    expect(s.currentDeviceId).toBe(USB_DEVICE_ID);
  });

  it('a stale transport-initiated disconnect does not clobber a same-device successor', async () => {
    const svc = service as unknown as {
      attachDisconnectListener: (t: unknown, id: string) => void;
      currentTransport: unknown;
      currentDeviceId: string;
      currentDisconnectHandler: (() => void) | null;
      markDeviceDisconnected: (id: string) => void;
    };

    // Live connection on USB_DEVICE_ID with its disconnect handler registered.
    const oldTransport = makeFakeTransport();
    svc.attachDisconnectListener(oldTransport, USB_DEVICE_ID);
    const oldHandler = getDisconnectHandler(oldTransport);
    svc.currentTransport = oldTransport;
    svc.currentDeviceId = USB_DEVICE_ID;
    service.startConnectionHealthMonitoring();

    // The SAME device reconnects: a successor takes over + registers its own
    // disconnect handler (attachDisconnectListener updates currentDisconnectHandler).
    const newTransport = makeFakeTransport();
    svc.attachDisconnectListener(newTransport, USB_DEVICE_ID);
    const newHandler = getDisconnectHandler(newTransport);
    svc.currentTransport = newTransport;
    svc.currentDeviceId = USB_DEVICE_ID;

    const markSpy = jest.spyOn(svc, 'markDeviceDisconnected');

    // The OLD transport now fires its (stale) disconnect event.
    oldHandler();

    // Successor untouched: still current, its handler intact, still monitored,
    // and no spurious 'disconnected' emitted for the live device.
    expect(svc.currentTransport).toBe(newTransport);
    expect(svc.currentDeviceId).toBe(USB_DEVICE_ID);
    expect(svc.currentDisconnectHandler).toBe(newHandler);
    expect(service.isHealthMonitoringActive()).toBe(true);
    expect(markSpy).not.toHaveBeenCalled();
  });

  it('a transport-initiated disconnect on the live transport detaches the listener AND closes it', async () => {
    const svc = service as unknown as {
      attachDisconnectListener: (t: unknown, id: string) => void;
      currentTransport: unknown;
      currentDeviceId: string;
      currentDisconnectHandler: (() => void) | null;
    };
    const fakeTransport = makeFakeTransport();
    svc.attachDisconnectListener(fakeTransport, USB_DEVICE_ID);
    const handler = getDisconnectHandler(fakeTransport);
    svc.currentTransport = fakeTransport;
    svc.currentDeviceId = USB_DEVICE_ID;
    service.on('error', () => {});
    service.startConnectionHealthMonitoring();

    // The connected transport fires its own 'disconnect' (device dropped).
    handler();
    // close() is dispatched on a microtask (fire-and-forget); flush it.
    await Promise.resolve();

    // Now routed through releaseTransport: listener detached + transport closed,
    // not just state cleared.
    expect(fakeTransport.off).toHaveBeenCalledWith('disconnect', handler);
    expect(fakeTransport.close).toHaveBeenCalledTimes(1);
    expect(service.isHealthMonitoringActive()).toBe(false);
    expect(svc.currentTransport).toBeNull();
    expect(svc.currentDisconnectHandler).toBeNull();
  });
});

// ===========================================================================
// (e) A cancel applies to the attempts in flight when it was requested, never
//     to a later one: every exit from connect() after it claims the connection
//     releases its own claim, so a later connect() is neither refused nor left
//     waiting on a stale in-progress flag.
// ===========================================================================

describe('connect claim is released on every exit', () => {
  /** The private connection-claim fields connect() sets and must clear. */
  const claim = () => {
    const s = service as unknown as {
      isConnecting: boolean;
      connectingDeviceId: string | null;
    };
    return {
      isConnecting: s.isConnecting,
      connectingDeviceId: s.connectingDeviceId,
    };
  };
  const RELEASED = {
    isConnecting: false,
    connectingDeviceId: null,
  };

  const flushMicrotasks = async () => {
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
  };

  /** Track a promise's outcome without awaiting it. */
  function track<T>(promise: Promise<T>) {
    const outcome: {
      status: 'pending' | 'resolved' | 'rejected';
      value?: T;
      error?: unknown;
    } = { status: 'pending' };
    promise.then(
      (value) => {
        outcome.status = 'resolved';
        outcome.value = value;
      },
      (error) => {
        outcome.status = 'rejected';
        outcome.error = error;
      }
    );
    return outcome;
  }

  const BLE_OVERLAP_ID = 'ble-device-1';

  async function initUsb() {
    jest
      .spyOn(ledgerDeviceStorage, 'loadDevices')
      .mockResolvedValue([persistedUsbDevice]);
    await service.initialize({ enableBle: true, enableUsb: true });
  }

  it('a connect cancelled in flight does not refuse the next connect', async () => {
    await initUsb();
    let resolveOpen!: (t: unknown) => void;
    mockHidTransport.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );

    const abort = new AbortController();
    const first = track(
      service.connect(USB_DEVICE_ID, {
        transportType: 'usb',
        signal: abort.signal,
      })
    );
    await flushMicrotasks();
    expect(mockHidTransport.open).toHaveBeenCalledTimes(1);

    // The user cancels while the open is pending; the open then lands.
    abort.abort();
    const late = makeFakeTransport();
    resolveOpen(late);
    await flushMicrotasks();

    expect(first.status).toBe('rejected');
    expect((first.error as Error).message).toBe('Connection cancelled');
    expect(late.close).toHaveBeenCalled();

    // Past the post-cancel cooldown, a new connect opens normally.
    jest.advanceTimersByTime(2000);
    const fake = makeFakeTransport();
    mockHidTransport.open.mockResolvedValueOnce(fake);
    const second = track(
      service.connect(USB_DEVICE_ID, { transportType: 'usb' })
    );
    await jest.advanceTimersByTimeAsync(1000);

    expect(second.error).toBeUndefined();
    expect(second.status).toBe('resolved');
    expect(second.value).toBe(fake);
    expect(claim()).toEqual(RELEASED);
  });

  it('a failed pre-loop BLE discovery start does not leave the connect claimed', async () => {
    const BLE_ID = 'ble-device-1';
    jest
      .spyOn(service, 'startDiscovery')
      .mockRejectedValueOnce(new Error('discovery start failed'))
      .mockResolvedValue(() => {});
    jest.spyOn(service, 'waitForDevice').mockResolvedValue(null);

    await expect(
      service.connect(BLE_ID, { transportType: 'ble' })
    ).rejects.toThrow('discovery start failed');

    // A later connect proceeds straight to the open instead of waiting out a
    // stale in-progress claim.
    const fake = makeFakeTransport();
    mockBleTransport.open.mockResolvedValueOnce(fake);
    const second = track(service.connect(BLE_ID, { transportType: 'ble' }));
    await jest.advanceTimersByTimeAsync(1000);

    expect(second.error).toBeUndefined();
    expect(second.status).toBe('resolved');
    expect(second.value).toBe(fake);
    expect(claim()).toEqual(RELEASED);
  });

  it('a successful connect releases the claim', async () => {
    await initUsb();
    const fake = makeFakeTransport();
    mockHidTransport.open.mockResolvedValueOnce(fake);

    await expect(
      service.connect(USB_DEVICE_ID, { transportType: 'usb' })
    ).resolves.toBe(fake);

    expect(claim()).toEqual(RELEASED);
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBe(fake);
    expect(service.isHealthMonitoringActive()).toBe(true);
  });

  /** BLE connects get permission and never discover the device (open by id). */
  function stubBleConnect() {
    jest
      .spyOn(
        service as unknown as {
          ensureBlePermissions: () => Promise<boolean>;
        },
        'ensureBlePermissions'
      )
      .mockResolvedValue(true);
    mockBleTransport.listen.mockImplementation(() => ({
      unsubscribe: jest.fn(),
    }));
    jest.spyOn(service, 'waitForDevice').mockResolvedValue(null);
  }

  /**
   * Two attempts that both claim the connection: the first is opening the
   * device, the second waits out the in-progress helpers (a short timeoutMs
   * keeps the wait brief) and then claims too, so both opens are pending at
   * once. The returned handles settle each open. Over BLE the device is never
   * discovered, so each attempt opens by its id. Both connect the same device
   * unless `secondDeviceId` names another.
   */
  async function twoOverlappingClaims(
    signals: { first?: AbortSignal; second?: AbortSignal } = {},
    transportType: 'usb' | 'ble' = 'usb',
    secondDeviceId?: string
  ) {
    const deviceId = transportType === 'ble' ? BLE_OVERLAP_ID : USB_DEVICE_ID;
    const leaf = transportType === 'ble' ? mockBleTransport : mockHidTransport;
    if (transportType === 'ble') {
      stubBleConnect();
    } else {
      await initUsb();
    }
    type PendingOpen = {
      resolve: (t: unknown) => void;
      reject: (e: Error) => void;
    };
    const opens: PendingOpen[] = [];
    const pendingOpen = () =>
      new Promise((resolve, reject) => {
        opens.push({ resolve, reject });
      });
    leaf.open
      .mockImplementationOnce(pendingOpen)
      .mockImplementationOnce(pendingOpen);

    const first = track(
      service.connect(deviceId, {
        transportType,
        signal: signals.first,
      })
    );
    await flushMicrotasks();
    expect(leaf.open).toHaveBeenCalledTimes(1);

    const second = track(
      service.connect(secondDeviceId ?? deviceId, {
        transportType,
        timeoutMs: 600,
        signal: signals.second,
      })
    );
    await jest.advanceTimersByTimeAsync(1000);
    expect(leaf.open).toHaveBeenCalledTimes(2);
    expect(first.status).toBe('pending');
    expect(second.status).toBe('pending');
    return { first, second, opens };
  }

  it('an abort stops every attempt its signal was passed to, not just the first to exit', async () => {
    const abort = new AbortController();
    const { first, second, opens } = await twoOverlappingClaims({
      first: abort.signal,
      second: abort.signal,
    });

    abort.abort();
    const lateFirst = makeFakeTransport();
    opens[0].resolve(lateFirst);
    await flushMicrotasks();
    const lateSecond = makeFakeTransport();
    opens[1].resolve(lateSecond);
    await flushMicrotasks();

    expect(first.status).toBe('rejected');
    expect((first.error as Error).message).toBe('Connection cancelled');
    expect(second.status).toBe('rejected');
    expect((second.error as Error).message).toBe('Connection cancelled');
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBeNull();
    expect(lateFirst.close).toHaveBeenCalled();
    expect(lateSecond.close).toHaveBeenCalled();
    expect(claim()).toEqual(RELEASED);
  });

  it("an attempt that exits leaves a newer attempt's claim for a later cancel", async () => {
    const abort = new AbortController();
    const { first, second, opens } = await twoOverlappingClaims({
      second: abort.signal,
    });

    // The first attempt fails without retrying and exits.
    opens[0].reject(new Error('Bluetooth permission denied'));
    await flushMicrotasks();
    expect(first.status).toBe('rejected');
    expect(claim()).toEqual({
      isConnecting: true,
      connectingDeviceId: USB_DEVICE_ID,
    });

    // An abort of its signal now still reaches the second attempt.
    abort.abort();
    const late = makeFakeTransport();
    opens[1].resolve(late);
    await flushMicrotasks();

    expect(second.status).toBe('rejected');
    expect((second.error as Error).message).toBe('Connection cancelled');
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBeNull();
    expect(late.close).toHaveBeenCalled();
    expect(claim()).toEqual(RELEASED);
  });

  it('a cancel still reaches an older attempt after the newer one exits', async () => {
    const abort = new AbortController();
    const { first, second, opens } = await twoOverlappingClaims({
      first: abort.signal,
    });

    // The newer attempt fails without retrying and exits first.
    opens[1].reject(new Error('Bluetooth permission denied'));
    await flushMicrotasks();
    expect(second.status).toBe('rejected');
    expect(first.status).toBe('pending');

    // An abort of its signal now still reaches the older attempt.
    abort.abort();
    const late = makeFakeTransport();
    opens[0].resolve(late);
    await flushMicrotasks();

    expect(first.status).toBe('rejected');
    expect((first.error as Error).message).toBe('Connection cancelled');
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBeNull();
    expect(late.close).toHaveBeenCalled();
    expect(claim()).toEqual(RELEASED);
  });

  it('secondConnectReusesFirstTransport', async () => {
    await initUsb();
    let resolveOpen!: (t: unknown) => void;
    mockHidTransport.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );
    const first = track(
      service.connect(USB_DEVICE_ID, { transportType: 'usb' })
    );
    await flushMicrotasks();
    expect(mockHidTransport.open).toHaveBeenCalledTimes(1);

    // The second connect waits while the first is opening the same device.
    mockHidTransport.open.mockResolvedValueOnce(makeFakeTransport());
    const second = track(
      service.connect(USB_DEVICE_ID, { transportType: 'usb' })
    );
    await jest.advanceTimersByTimeAsync(300);
    expect(second.status).toBe('pending');

    const fakeA = makeFakeTransport();
    resolveOpen(fakeA);
    await jest.advanceTimersByTimeAsync(1000);

    expect(first.status).toBe('resolved');
    expect(first.value).toBe(fakeA);
    expect(second.error).toBeUndefined();
    expect(second.status).toBe('resolved');
    expect(second.value).toBe(fakeA);
    expect(mockHidTransport.open).toHaveBeenCalledTimes(1);
    expect(fakeA.off).not.toHaveBeenCalled();
    expect(fakeA.close).not.toHaveBeenCalled();
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBe(fakeA);
    expect(claim()).toEqual(RELEASED);
  });

  it('overlapAfterWaitTimeoutKeepsFirstCommit', async () => {
    const { first, second, opens } = await twoOverlappingClaims();

    const fakeA = makeFakeTransport();
    opens[0].resolve(fakeA);
    await flushMicrotasks();
    expect(first.status).toBe('resolved');
    expect(first.value).toBe(fakeA);

    // The second attempt's open lands after the first has committed.
    const fakeB = makeFakeTransport();
    opens[1].resolve(fakeB);
    await flushMicrotasks();

    expect(second.error).toBeUndefined();
    expect(second.status).toBe('resolved');
    expect(second.value).toBe(fakeA);
    expect(fakeB.close).toHaveBeenCalled();
    expect(fakeA.close).not.toHaveBeenCalled();
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBe(fakeA);
    expect(claim()).toEqual(RELEASED);
  });

  // A BLE close() schedules a disconnect of the physical device, and open(id)
  // can return the cached instance already committed.
  it('bleOverlapSameInstanceIsNotClosed', async () => {
    const { first, second, opens } = await twoOverlappingClaims({}, 'ble');

    const fakeA = makeFakeTransport();
    opens[0].resolve(fakeA);
    await flushMicrotasks();
    expect(first.status).toBe('resolved');
    expect(first.value).toBe(fakeA);

    // The second open resolves to the committed instance itself.
    opens[1].resolve(fakeA);
    await flushMicrotasks();

    expect(second.error).toBeUndefined();
    expect(second.status).toBe('resolved');
    expect(second.value).toBe(fakeA);
    expect(fakeA.close).not.toHaveBeenCalled();
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBe(fakeA);
    expect(claim()).toEqual(RELEASED);
  });

  it('bleOverlapDuplicateIsNotClosed', async () => {
    const { first, second, opens } = await twoOverlappingClaims({}, 'ble');

    const fakeA = makeFakeTransport();
    opens[0].resolve(fakeA);
    await flushMicrotasks();
    expect(first.status).toBe('resolved');
    expect(first.value).toBe(fakeA);

    // A distinct transport on the same peripheral lands after the commit.
    const fakeB = makeFakeTransport();
    opens[1].resolve(fakeB);
    await flushMicrotasks();

    expect(second.error).toBeUndefined();
    expect(second.status).toBe('resolved');
    expect(second.value).toBe(fakeA);
    expect(fakeA.close).not.toHaveBeenCalled();
    expect(fakeB.close).not.toHaveBeenCalled();
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBe(fakeA);
    expect(claim()).toEqual(RELEASED);
  });

  /**
   * Abort `abort` once the nth BLE open has passed openBleTransport's own
   * cancel check, so the cancel is first seen by connect's post-open check.
   */
  function abortAfterBleOpen(abort: AbortController, nth: number) {
    const s = service as unknown as {
      openBleTransport: (...args: unknown[]) => Promise<unknown>;
    };
    const original = s.openBleTransport.bind(service);
    let calls = 0;
    jest.spyOn(s, 'openBleTransport').mockImplementation(async (...args) => {
      calls += 1;
      const call = calls;
      const transport = await original(...args);
      if (call === nth) abort.abort();
      return transport;
    });
  }

  const currentTransport = () =>
    (service as unknown as { currentTransport: unknown }).currentTransport;

  // A cancelled connect must not close a transport another call committed on
  // the same BLE device: BLE close() schedules a disconnect of the device.
  it('bleCancelAfterOpenKeepsCommittedInstance', async () => {
    const abortB = new AbortController();
    abortAfterBleOpen(abortB, 2);
    const { first, second, opens } = await twoOverlappingClaims(
      { second: abortB.signal },
      'ble'
    );

    const fakeA = makeFakeTransport();
    opens[0].resolve(fakeA);
    await flushMicrotasks();
    expect(first.status).toBe('resolved');
    expect(first.value).toBe(fakeA);

    // The second open returns the committed instance, then its call is aborted.
    opens[1].resolve(fakeA);
    await flushMicrotasks();

    expect(abortB.signal.aborted).toBe(true);
    expect(second.status).toBe('rejected');
    expect((second.error as Error).message).toBe('Connection cancelled');
    expect(fakeA.close).not.toHaveBeenCalled();
    expect(currentTransport()).toBe(fakeA);
  });

  it('bleCancelAfterOpenKeepsCommittedDevice', async () => {
    const abortB = new AbortController();
    abortAfterBleOpen(abortB, 2);
    const { first, second, opens } = await twoOverlappingClaims(
      { second: abortB.signal },
      'ble'
    );

    const fakeA = makeFakeTransport();
    opens[0].resolve(fakeA);
    await flushMicrotasks();
    expect(first.value).toBe(fakeA);

    // A distinct transport on the same peripheral lands, then its call aborts.
    const fakeB = makeFakeTransport();
    opens[1].resolve(fakeB);
    await flushMicrotasks();

    expect(abortB.signal.aborted).toBe(true);
    expect(second.status).toBe('rejected');
    expect((second.error as Error).message).toBe('Connection cancelled');
    expect(fakeA.close).not.toHaveBeenCalled();
    expect(fakeB.close).not.toHaveBeenCalled();
    expect(currentTransport()).toBe(fakeA);
  });

  it('bleCancelDuringOpenKeepsCommittedInstance', async () => {
    const abortB = new AbortController();
    const { first, second, opens } = await twoOverlappingClaims(
      { second: abortB.signal },
      'ble'
    );

    const fakeA = makeFakeTransport();
    opens[0].resolve(fakeA);
    await flushMicrotasks();
    expect(first.value).toBe(fakeA);

    // Aborted while its open is pending: openBleTransport sees the cancel.
    abortB.abort();
    opens[1].resolve(fakeA);
    await flushMicrotasks();

    expect(second.status).toBe('rejected');
    expect((second.error as Error).message).toBe('Connection cancelled');
    expect(fakeA.close).not.toHaveBeenCalled();
    expect(currentTransport()).toBe(fakeA);
  });

  it('bleCancelAfterOpenWithNothingCommittedStillCloses', async () => {
    stubBleConnect();
    const abort = new AbortController();
    abortAfterBleOpen(abort, 1);
    const fake = makeFakeTransport();
    mockBleTransport.open.mockResolvedValueOnce(fake);

    const call = track(
      service.connect(BLE_OVERLAP_ID, {
        transportType: 'ble',
        signal: abort.signal,
      })
    );
    await jest.advanceTimersByTimeAsync(1000);

    expect(abort.signal.aborted).toBe(true);
    expect(call.status).toBe('rejected');
    expect((call.error as Error).message).toBe('Connection cancelled');
    expect(fake.close).toHaveBeenCalled();
    expect(currentTransport()).toBeNull();
    expect(claim()).toEqual(RELEASED);
  });

  it('bleCancelDuringOpenWithNothingCommittedStillCloses', async () => {
    stubBleConnect();
    let resolveOpen!: (t: unknown) => void;
    mockBleTransport.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );
    const abort = new AbortController();
    const call = track(
      service.connect(BLE_OVERLAP_ID, {
        transportType: 'ble',
        signal: abort.signal,
      })
    );
    await flushMicrotasks();
    expect(mockBleTransport.open).toHaveBeenCalledTimes(1);

    abort.abort();
    const fake = makeFakeTransport();
    resolveOpen(fake);
    await flushMicrotasks();

    expect(call.status).toBe('rejected');
    expect((call.error as Error).message).toBe('Connection cancelled');
    expect(fake.close).toHaveBeenCalled();
    expect(currentTransport()).toBeNull();
    expect(claim()).toEqual(RELEASED);
  });

  type FakeBleTransport = ReturnType<typeof makeFakeBleTransport>;
  /** The library's per-device cache of the newest BLE instance. */
  const bleCache = new Map<string, FakeBleTransport>();
  beforeEach(() => bleCache.clear());
  const clearCachedTimer = (id: string) => {
    const cached = bleCache.get(id);
    if (cached?.disconnectTimeout) clearTimeout(cached.disconnectTimeout);
  };

  /**
   * A BLE transport modeled on the library's. Constructing one clears the
   * queued disconnect of the instance cached for its device and replaces it in
   * the cache. close() clears the cached instance's queued disconnect, then
   * queues its own, which disconnects only while the instance reads
   * isConnected; close() settles on the exchange in flight or that timer,
   * whichever is first.
   */
  function makeFakeBleTransport(
    id: string,
    disconnectDevice: jest.Mock,
    exchangeBusy?: Promise<void>
  ) {
    const transport = {
      ...makeFakeTransport(),
      isConnected: true,
      disconnectTimeout: null as ReturnType<typeof setTimeout> | null,
    };
    transport.close = jest.fn(() => {
      clearCachedTimer(id);
      const timerDone = new Promise<void>((resolve) => {
        transport.disconnectTimeout = setTimeout(() => {
          if (transport.isConnected) disconnectDevice(id);
          resolve();
        }, 5000);
      });
      return Promise.race([exchangeBusy ?? Promise.resolve(), timerDone]);
    });
    clearCachedTimer(id);
    bleCache.set(id, transport);
    return transport;
  }

  /** An open by id that hits the library's cache: the cached instance, its queued disconnect cleared. */
  function reopenCachedBle(id: string): FakeBleTransport {
    const cached = bleCache.get(id);
    if (!cached) throw new Error(`no cached BLE transport for ${id}`);
    clearCachedTimer(id);
    return cached;
  }

  /**
   * Connect by id (discovery is stubbed, so the service opens by id). With no
   * transport given, the open misses the library's cache and a new instance
   * is constructed, which is only faithful while nothing is cached for the
   * device; a reopen that hits the cache passes reopenCachedBle(id).
   */
  async function connectFakeBle(
    id: string,
    disconnectDevice: jest.Mock,
    transport: FakeBleTransport | null = null
  ) {
    if (!transport && bleCache.has(id)) {
      throw new Error(`an open by id hits the cached ${id}: reopenCachedBle`);
    }
    const opened = transport ?? makeFakeBleTransport(id, disconnectDevice);
    mockBleTransport.open.mockResolvedValueOnce(opened);
    const call = track(service.connect(id, { transportType: 'ble' }));
    await jest.advanceTimersByTimeAsync(1000);
    expect(call.value).toBe(opened);
    expect(currentTransport()).toBe(opened);
    return opened;
  }

  it('an overlapping BLE commit cancels the disconnect queued by a canceled open', async () => {
    const disconnectDevice = jest.fn();
    const abortA = new AbortController();
    const { first, second, opens } = await twoOverlappingClaims(
      { first: abortA.signal },
      'ble'
    );
    // Both instances exist before A is closed, so B is the cached one.
    const fakeA = makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);
    const fakeB = makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);

    abortA.abort();
    opens[0].resolve(fakeA);
    await flushMicrotasks();
    expect(first.status).toBe('rejected');
    expect(fakeA.close).toHaveBeenCalledTimes(1);
    expect(fakeA.disconnectTimeout).not.toBeNull();
    expect(currentTransport()).toBeNull();

    opens[1].resolve(fakeB);
    await flushMicrotasks();
    expect(second.value).toBe(fakeB);
    expect(currentTransport()).toBe(fakeB);

    jest.advanceTimersByTime(5000);
    expect(disconnectDevice).not.toHaveBeenCalled();
    expect(fakeA.isConnected).toBe(false);
    expect(fakeB.isConnected).toBe(true);
  });

  /**
   * Commit `original`, then land a duplicate for an overlapping call. The
   * duplicate is left open and becomes the library's cached instance.
   */
  async function commitWithCachedDuplicate(
    disconnectDevice: jest.Mock,
    exchangeBusy?: Promise<void>
  ) {
    const { first, second, opens } = await twoOverlappingClaims({}, 'ble');
    const original = makeFakeBleTransport(
      BLE_OVERLAP_ID,
      disconnectDevice,
      exchangeBusy
    );
    opens[0].resolve(original);
    await flushMicrotasks();
    expect(first.value).toBe(original);

    const duplicate = makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);
    opens[1].resolve(duplicate);
    await flushMicrotasks();
    expect(second.value).toBe(original);
    expect(duplicate.close).not.toHaveBeenCalled();
    expect(bleCache.get(BLE_OVERLAP_ID)).toBe(duplicate);
    return original;
  }

  it('reconnecting after a BLE duplicate cancels the disconnect queued by the original transport', async () => {
    const disconnectDevice = jest.fn();
    const original = await commitWithCachedDuplicate(disconnectDevice);

    await service.disconnect();
    expect(original.close).toHaveBeenCalledTimes(1);
    expect(original.disconnectTimeout).not.toBeNull();
    // The open by id hits the cache and hands the duplicate back.
    await connectFakeBle(
      BLE_OVERLAP_ID,
      disconnectDevice,
      reopenCachedBle(BLE_OVERLAP_ID)
    );

    jest.advanceTimersByTime(5000);
    expect(disconnectDevice).not.toHaveBeenCalled();
    expect(original.isConnected).toBe(false);
  });

  it('a disconnect awaiting a busy exchange on an uncached BLE transport settles after a same-device commit', async () => {
    const disconnectDevice = jest.fn();
    // An exchange that never settles, e.g. a prompt left open on the device.
    const original = await commitWithCachedDuplicate(
      disconnectDevice,
      new Promise<void>(() => {})
    );

    const disconnecting = track(service.disconnect());
    await flushMicrotasks();
    expect(original.close).toHaveBeenCalledTimes(1);
    expect(disconnecting.status).toBe('pending');
    // The open by id hits the cache: it clears only the duplicate's timer.
    await connectFakeBle(
      BLE_OVERLAP_ID,
      disconnectDevice,
      reopenCachedBle(BLE_OVERLAP_ID)
    );

    await jest.advanceTimersByTimeAsync(5000);
    expect(disconnecting.status).toBe('resolved');
    expect(disconnectDevice).not.toHaveBeenCalled();
  });

  it('a defused BLE transport committed again disconnects on its own close', async () => {
    const disconnectDevice = jest.fn();
    const abortA = new AbortController();
    const { first, second, opens } = await twoOverlappingClaims(
      { first: abortA.signal },
      'ble'
    );
    // Y exists before X, so X is the cached instance when Y commits.
    const fakeY = makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);
    const fakeX = makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);
    abortA.abort();
    opens[0].resolve(fakeX);
    await flushMicrotasks();
    expect(first.status).toBe('rejected');
    opens[1].resolve(fakeY);
    await flushMicrotasks();
    expect(second.value).toBe(fakeY);
    expect(fakeX.isConnected).toBe(false);
    // Past the post-cancel cooldown the canceled open started.
    await jest.advanceTimersByTimeAsync(1500);

    // A later open by id hits the cache and hands X back.
    await service.disconnect();
    await connectFakeBle(
      BLE_OVERLAP_ID,
      disconnectDevice,
      reopenCachedBle(BLE_OVERLAP_ID)
    );
    expect(fakeX.isConnected).toBe(true);
    expect(fakeY.isConnected).toBe(false);

    await service.disconnect();
    await jest.advanceTimersByTimeAsync(5000);
    expect(disconnectDevice).toHaveBeenCalledTimes(1);
    expect(disconnectDevice).toHaveBeenCalledWith(BLE_OVERLAP_ID);
  });

  it('a canceled BLE open disconnects the device if no transport commits', async () => {
    stubBleConnect();
    const disconnectDevice = jest.fn();
    const abort = new AbortController();
    abortAfterBleOpen(abort, 1);
    const fake = makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);
    mockBleTransport.open.mockResolvedValueOnce(fake);

    const call = track(
      service.connect(BLE_OVERLAP_ID, {
        transportType: 'ble',
        signal: abort.signal,
      })
    );
    await jest.advanceTimersByTimeAsync(1000);
    expect(call.status).toBe('rejected');
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(currentTransport()).toBeNull();

    jest.advanceTimersByTime(5000);
    expect(disconnectDevice).toHaveBeenCalledTimes(1);
    expect(disconnectDevice).toHaveBeenCalledWith(BLE_OVERLAP_ID);
  });

  it('an explicit BLE disconnect fires when there is no reconnect', async () => {
    stubBleConnect();
    const disconnectDevice = jest.fn();
    await connectFakeBle(BLE_OVERLAP_ID, disconnectDevice);
    await service.disconnect();

    jest.advanceTimersByTime(5000);
    expect(disconnectDevice).toHaveBeenCalledTimes(1);
    expect(disconnectDevice).toHaveBeenCalledWith(BLE_OVERLAP_ID);
  });

  it('committing a different BLE device leaves the disconnect queued for the first device', async () => {
    stubBleConnect();
    const disconnectDevice = jest.fn();
    await connectFakeBle(BLE_OVERLAP_ID, disconnectDevice);
    await service.disconnect();
    await connectFakeBle('ble-device-2', disconnectDevice);

    jest.advanceTimersByTime(5000);
    expect(disconnectDevice).toHaveBeenCalledTimes(1);
    expect(disconnectDevice).toHaveBeenCalledWith(BLE_OVERLAP_ID);
  });

  /** An exchange that never settles, e.g. a prompt left open on the device. */
  const neverSettles = () => new Promise<void>(() => {});

  /**
   * Commit a BLE transport with an exchange in flight that never settles. It
   * is the library's cached instance, so an open by id clears the queued
   * disconnect its close() waits on.
   */
  async function commitCachedBusyBle(disconnectDevice: jest.Mock) {
    stubBleConnect();
    return connectFakeBle(
      BLE_OVERLAP_ID,
      disconnectDevice,
      makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice, neverSettles())
    );
  }

  it('a disconnect of a busy cached BLE transport settles after its device is opened again', async () => {
    const disconnectDevice = jest.fn();
    const busy = await commitCachedBusyBle(disconnectDevice);

    const disconnecting = track(service.disconnect());
    await flushMicrotasks();
    expect(busy.close).toHaveBeenCalledTimes(1);
    expect(disconnecting.status).toBe('pending');
    // The open by id hits the cache and clears the timer close() waits on.
    await connectFakeBle(
      BLE_OVERLAP_ID,
      disconnectDevice,
      reopenCachedBle(BLE_OVERLAP_ID)
    );

    // connectFakeBle ran the clock 1 s past the disconnect.
    await jest.advanceTimersByTimeAsync(4000);
    expect(disconnecting.status).toBe('pending');
    await jest.advanceTimersByTimeAsync(1000);
    expect(disconnecting.status).toBe('resolved');
    expect(disconnectDevice).not.toHaveBeenCalled();
    expect(currentTransport()).toBe(busy);
  });

  it('a forced reconnect settles after another call opens its busy BLE device again', async () => {
    // A device that disconnects leaves the library's cache.
    const disconnectDevice = jest.fn((id: string) => bleCache.delete(id));
    const busy = await commitCachedBusyBle(disconnectDevice);
    const fresh = () => makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);
    mockBleTransport.open.mockImplementation(async (id: string) =>
      bleCache.has(id) ? reopenCachedBle(id) : fresh()
    );

    const forced = track(
      service.connect(BLE_OVERLAP_ID, {
        transportType: 'ble',
        forceReconnect: true,
      })
    );
    await flushMicrotasks();
    expect(busy.close).toHaveBeenCalledTimes(1);
    expect(forced.status).toBe('pending');
    // Another call opens the device by id and commits the cached instance.
    await connectFakeBle(
      BLE_OVERLAP_ID,
      disconnectDevice,
      reopenCachedBle(BLE_OVERLAP_ID)
    );

    // The forced call then closes that commit too, before it opens its own.
    await jest.advanceTimersByTimeAsync(12000);
    expect(forced.error).toBeUndefined();
    expect(forced.status).toBe('resolved');
    expect(forced.value).not.toBe(busy);
    expect(currentTransport()).toBe(forced.value);
    expect(claim()).toEqual(RELEASED);
  });

  it('a USB disconnect waits for its close however long it takes', async () => {
    await initUsb();
    const fake = makeFakeTransport();
    let resolveClose!: () => void;
    fake.close = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClose = resolve;
        })
    );
    mockHidTransport.open.mockResolvedValueOnce(fake);
    await service.connect(USB_DEVICE_ID, { transportType: 'usb' });

    const disconnecting = track(service.disconnect());
    await jest.advanceTimersByTimeAsync(60000);
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(disconnecting.status).toBe('pending');

    resolveClose();
    await flushMicrotasks();
    expect(disconnecting.status).toBe('resolved');
  });

  it('a BLE disconnect whose close settles leaves no timer behind', async () => {
    stubBleConnect();
    const disconnectDevice = jest.fn();
    const fake = makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);
    // Without the library's own 5 s timer, only the service's could be left.
    fake.close = jest.fn().mockResolvedValue(undefined);
    await connectFakeBle(BLE_OVERLAP_ID, disconnectDevice, fake);

    const disconnecting = track(service.disconnect());
    await flushMicrotasks();
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(disconnecting.status).toBe('resolved');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a BLE close that rejects after disconnect() stopped waiting emits one error', async () => {
    stubBleConnect();
    const disconnectDevice = jest.fn();
    const fake = makeFakeBleTransport(BLE_OVERLAP_ID, disconnectDevice);
    let rejectClose!: (error: Error) => void;
    fake.close = jest.fn(
      () =>
        new Promise<void>((_, reject) => {
          rejectClose = reject;
        })
    );
    await connectFakeBle(BLE_OVERLAP_ID, disconnectDevice, fake);
    const errors: Error[] = [];
    service.on('error', (error) => errors.push(error));
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);

    try {
      const disconnecting = track(service.disconnect());
      await jest.advanceTimersByTimeAsync(6000);
      expect(disconnecting.status).toBe('resolved');
      expect(errors).toEqual([]);

      const failure = new Error('close failed');
      rejectClose(failure);
      await flushMicrotasks();
      expect(errors).toEqual([failure]);

      // Node reports an unhandled rejection only once a real turn ends.
      jest.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  describe.each(['usb', 'ble'] as const)(
    'two %s connects to different devices',
    (transportType) => {
      const leaf =
        transportType === 'ble' ? mockBleTransport : mockHidTransport;
      const firstId = transportType === 'ble' ? BLE_OVERLAP_ID : USB_DEVICE_ID;
      const secondId = transportType === 'ble' ? 'ble-device-2' : '1:3';
      const SUPERSEDED = 'Another Ledger device was connected instead.';
      let events: string[];

      /** Both devices are known, so their events and getConnectedDevice() work. */
      async function overlapDifferentDevices() {
        jest.spyOn(ledgerDeviceStorage, 'loadDevices').mockResolvedValue([
          { ...persistedUsbDevice, id: firstId, type: transportType },
          {
            ...persistedUsbDevice,
            id: secondId,
            type: transportType,
            productId: 3,
          },
        ]);
        await service.initialize({ enableBle: true, enableUsb: true });
        events = [];
        service.on('connected', ({ id }) => events.push(`connected ${id}`));
        service.on('disconnected', ({ id }) =>
          events.push(`disconnected ${id}`)
        );
        return twoOverlappingClaims({}, transportType, secondId);
      }

      function expectSuperseded(call: { status: string; error?: unknown }) {
        expect(call.status).toBe('rejected');
        expect(call.error).toBeInstanceOf(LedgerDeviceNotConnectedError);
        expect((call.error as Error).message).toBe(SUPERSEDED);
      }

      it('the newest claim replaces a transport the older one committed first', async () => {
        const { first, second, opens } = await overlapDifferentDevices();
        const older = makeFakeTransport();
        opens[0].resolve(older);
        await flushMicrotasks();
        expect(first.value).toBe(older);
        const olderHandler = getDisconnectHandler(older);

        const newest = makeFakeTransport();
        opens[1].resolve(newest);
        await flushMicrotasks();

        expect(second.error).toBeUndefined();
        expect(second.value).toBe(newest);
        expect(currentTransport()).toBe(newest);
        expect(older.off).toHaveBeenCalledTimes(1);
        expect(older.off).toHaveBeenCalledWith('disconnect', olderHandler);
        expect(older.close).toHaveBeenCalledTimes(1);
        expect(newest.off).not.toHaveBeenCalled();
        expect(newest.close).not.toHaveBeenCalled();
        expect(events).toEqual([
          `connected ${firstId}`,
          `disconnected ${firstId}`,
          `connected ${secondId}`,
        ]);
        expect(service.getConnectedDevice()?.id).toBe(secondId);
        expect(service.isHealthMonitoringActive()).toBe(true);
        expect(claim()).toEqual(RELEASED);
      });

      it('an older claim that lands second is closed and ends', async () => {
        const { first, second, opens } = await overlapDifferentDevices();
        const newest = makeFakeTransport();
        opens[1].resolve(newest);
        await flushMicrotasks();
        expect(second.value).toBe(newest);

        // Its close waits on the device; the connect must not wait on it.
        const older = makeFakeTransport();
        older.close = jest.fn(neverSettles);
        opens[0].resolve(older);
        await flushMicrotasks();

        expectSuperseded(first);
        expect(older.close).toHaveBeenCalledTimes(1);
        expect(older.on).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(10000);
        expect(leaf.open).toHaveBeenCalledTimes(2);
        expect(newest.off).not.toHaveBeenCalled();
        expect(newest.close).not.toHaveBeenCalled();
        expect(currentTransport()).toBe(newest);
        expect(service.getConnectedDevice()?.id).toBe(secondId);
        expect(events).toEqual([`connected ${secondId}`]);
        expect(claim()).toEqual(RELEASED);
      });

      it('an older claim waiting to retry ends without opening again', async () => {
        const { first, second, opens } = await overlapDifferentDevices();
        opens[0].reject(new Error('open failed'));
        await flushMicrotasks();
        expect(first.status).toBe('pending');

        const newest = makeFakeTransport();
        opens[1].resolve(newest);
        await flushMicrotasks();
        expect(second.value).toBe(newest);

        leaf.open.mockResolvedValueOnce(makeFakeTransport());
        await jest.advanceTimersByTimeAsync(2000);

        expect(leaf.open).toHaveBeenCalledTimes(2);
        expectSuperseded(first);
        expect(newest.close).not.toHaveBeenCalled();
        expect(currentTransport()).toBe(newest);
        expect(claim()).toEqual(RELEASED);
      });

      it('the newest claim still retries after an older one commits', async () => {
        const { first, second, opens } = await overlapDifferentDevices();
        opens[1].reject(new Error('open failed'));
        await flushMicrotasks();
        const older = makeFakeTransport();
        opens[0].resolve(older);
        await flushMicrotasks();
        expect(first.value).toBe(older);
        expect(second.status).toBe('pending');

        const newest = makeFakeTransport();
        leaf.open.mockResolvedValueOnce(newest);
        await jest.advanceTimersByTimeAsync(2000);

        expect(second.value).toBe(newest);
        expect(older.close).toHaveBeenCalledTimes(1);
        expect(currentTransport()).toBe(newest);
        expect(claim()).toEqual(RELEASED);
      });

      it('a canceled third claim does not make the newer live one lose', async () => {
        const { first, second, opens } = await overlapDifferentDevices();
        // The third call claims too, then is canceled while its open is pending.
        const abort = new AbortController();
        let rejectThird!: (error: Error) => void;
        leaf.open.mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              rejectThird = reject;
            })
        );
        const third = track(
          service.connect(firstId, {
            transportType,
            timeoutMs: 600,
            signal: abort.signal,
          })
        );
        await jest.advanceTimersByTimeAsync(1000);
        expect(leaf.open).toHaveBeenCalledTimes(3);
        abort.abort();
        rejectThird(new Error('open failed'));
        await flushMicrotasks();
        expect(third.status).toBe('rejected');

        const older = makeFakeTransport();
        opens[0].resolve(older);
        await flushMicrotasks();
        expect(first.value).toBe(older);
        const newer = makeFakeTransport();
        opens[1].resolve(newer);
        await flushMicrotasks();

        expect(second.error).toBeUndefined();
        expect(second.value).toBe(newer);
        expect(currentTransport()).toBe(newer);
        expect(older.close).toHaveBeenCalledTimes(1);
        expect(newer.close).not.toHaveBeenCalled();
        expect(claim()).toEqual(RELEASED);
      });
    }
  );

  describe('an older BLE connect that fails after a newer one committed', () => {
    /**
     * Two overlapping BLE connects: the newer commits, then the older one's
     * open fails. From the commit on, listen() acts like the library's: unless
     * it is unsubscribed first, it disconnects the connected Ledger before it
     * scans.
     */
    async function failOlderAfterNewerCommits(secondDeviceId?: string) {
      const { first, second, opens } = await twoOverlappingClaims(
        {},
        'ble',
        secondDeviceId
      );
      const newest = makeFakeTransport();
      opens[1].resolve(newest);
      await flushMicrotasks();
      expect(second.value).toBe(newest);

      let connected = true;
      mockBleTransport.listen.mockClear();
      mockBleTransport.listen.mockImplementation(() => {
        let unsubscribed = false;
        void Promise.resolve().then(() => {
          if (unsubscribed || !connected) return;
          connected = false;
          getDisconnectHandler(newest)();
        });
        return {
          unsubscribe: jest.fn(() => {
            unsubscribed = true;
          }),
        };
      });
      // What a retry would open.
      mockBleTransport.open.mockResolvedValueOnce(makeFakeTransport());

      opens[0].reject(new Error('open failed'));
      await jest.advanceTimersByTimeAsync(10000);
      return { first, newest };
    }

    function expectLinkKept(newest: ReturnType<typeof makeFakeTransport>) {
      expect(currentTransport()).toBe(newest);
      expect(newest.close).not.toHaveBeenCalled();
      expect(mockBleTransport.listen).not.toHaveBeenCalled();
      expect(mockBleTransport.open).toHaveBeenCalledTimes(2);
      expect(claim()).toEqual(RELEASED);
    }

    it('for another device ends without scanning over the live link', async () => {
      const { first, newest } =
        await failOlderAfterNewerCommits('ble-device-2');

      expectLinkKept(newest);
      expect(first.status).toBe('rejected');
      expect(first.error).toBeInstanceOf(LedgerDeviceNotConnectedError);
      expect((first.error as Error).message).toBe(
        'Another Ledger device was connected instead.'
      );
    });

    it('for the same device resolves to the live transport', async () => {
      const { first, newest } = await failOlderAfterNewerCommits();

      expectLinkKept(newest);
      expect(first.error).toBeUndefined();
      expect(first.value).toBe(newest);
    });
  });

  /** The per-claim counter connect() keeps. */
  const counters = () => {
    const s = service as unknown as { connectClaim: number };
    return { claims: s.connectClaim };
  };

  it('a cancel during the post-cancel cooldown stops a connect before it claims', async () => {
    await initUsb();
    // A first connect is cancelled while its open is pending, which starts the
    // post-cancel cooldown.
    let resolveOpen!: (t: unknown) => void;
    mockHidTransport.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );
    const firstAbort = new AbortController();
    const first = track(
      service.connect(USB_DEVICE_ID, {
        transportType: 'usb',
        signal: firstAbort.signal,
      })
    );
    await flushMicrotasks();
    firstAbort.abort();
    resolveOpen(makeFakeTransport());
    await flushMicrotasks();
    expect(first.status).toBe('rejected');
    const claimsBefore = counters().claims;

    // A second connect starts inside the cooldown and is cancelled while it
    // waits there.
    mockHidTransport.open.mockResolvedValueOnce(makeFakeTransport());
    const secondAbort = new AbortController();
    const second = track(
      service.connect(USB_DEVICE_ID, {
        transportType: 'usb',
        signal: secondAbort.signal,
      })
    );
    await flushMicrotasks();
    expect(second.status).toBe('pending');
    secondAbort.abort();
    await jest.advanceTimersByTimeAsync(2000);

    expect(second.status).toBe('rejected');
    expect((second.error as Error).message).toBe('Connection cancelled');
    expect(mockHidTransport.open).toHaveBeenCalledTimes(1);
    expect(counters()).toEqual({ claims: claimsBefore });
    expect(claim()).toEqual(RELEASED);
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBeNull();
  });

  it('a cancel while a connect waits on another attempt stops it before it claims', async () => {
    await initUsb();
    let resolveOpen!: (t: unknown) => void;
    mockHidTransport.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );
    // One signal shared by both calls, as a flow passes to each connect.
    const abort = new AbortController();
    const first = track(
      service.connect(USB_DEVICE_ID, {
        transportType: 'usb',
        signal: abort.signal,
      })
    );
    await flushMicrotasks();
    expect(mockHidTransport.open).toHaveBeenCalledTimes(1);
    const claimsBefore = counters().claims;

    // The second connect waits for the first attempt's claim to clear.
    mockHidTransport.open.mockResolvedValueOnce(makeFakeTransport());
    const second = track(
      service.connect(USB_DEVICE_ID, {
        transportType: 'usb',
        signal: abort.signal,
      })
    );
    await jest.advanceTimersByTimeAsync(300);
    expect(second.status).toBe('pending');

    // The abort reaches both; the first then exits and releases its claim.
    abort.abort();
    resolveOpen(makeFakeTransport());
    await jest.advanceTimersByTimeAsync(1000);

    expect(first.status).toBe('rejected');
    expect((first.error as Error).message).toBe('Connection cancelled');
    expect(second.status).toBe('rejected');
    expect((second.error as Error).message).toBe('Connection cancelled');
    expect(mockHidTransport.open).toHaveBeenCalledTimes(1);
    expect(counters()).toEqual({ claims: claimsBefore });
    expect(claim()).toEqual(RELEASED);
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBeNull();
  });

  it('abortOfOneCallDoesNotEndAnother', async () => {
    await initUsb();
    let resolveOpen!: (t: unknown) => void;
    mockHidTransport.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );
    const abortA = new AbortController();
    const first = track(
      service.connect(USB_DEVICE_ID, {
        transportType: 'usb',
        signal: abortA.signal,
      })
    );
    await flushMicrotasks();
    expect(mockHidTransport.open).toHaveBeenCalledTimes(1);

    // The second call has its own signal and waits on the first.
    const abortB = new AbortController();
    const fakeB = makeFakeTransport();
    mockHidTransport.open.mockResolvedValueOnce(fakeB);
    const second = track(
      service.connect(USB_DEVICE_ID, {
        transportType: 'usb',
        signal: abortB.signal,
      })
    );
    await jest.advanceTimersByTimeAsync(300);
    expect(second.status).toBe('pending');

    // Only the first call is aborted; its open then lands.
    abortA.abort();
    const lateA = makeFakeTransport();
    resolveOpen(lateA);
    await jest.advanceTimersByTimeAsync(1000);

    expect(first.status).toBe('rejected');
    expect((first.error as Error).message).toBe('Connection cancelled');
    expect(lateA.close).toHaveBeenCalled();
    expect(second.error).toBeUndefined();
    expect(second.status).toBe('resolved');
    expect(second.value).toBe(fakeB);
    expect(mockHidTransport.open).toHaveBeenCalledTimes(2);
    expect(
      (service as unknown as { currentTransport: unknown }).currentTransport
    ).toBe(fakeB);
    expect(claim()).toEqual(RELEASED);
  });

  it('abortWhileWaitingOnAnotherAttemptSettlesBeforeItsTimeout', async () => {
    await initUsb();
    let resolveOpen!: (t: unknown) => void;
    mockHidTransport.open.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        })
    );
    const first = track(
      service.connect(USB_DEVICE_ID, { transportType: 'usb' })
    );
    await flushMicrotasks();

    // The second call waits on the first (a 10 s wait by default).
    const abort = new AbortController();
    const second = track(
      service.connect(USB_DEVICE_ID, {
        transportType: 'usb',
        signal: abort.signal,
      })
    );
    await jest.advanceTimersByTimeAsync(300);
    expect(second.status).toBe('pending');

    abort.abort();
    await jest.advanceTimersByTimeAsync(150);

    expect(second.status).toBe('rejected');
    expect((second.error as Error).message).toBe('Connection cancelled');
    expect(first.status).toBe('pending');
    expect(mockHidTransport.open).toHaveBeenCalledTimes(1);

    const fake = makeFakeTransport();
    resolveOpen(fake);
    await flushMicrotasks();
    expect(first.status).toBe('resolved');
    expect(first.value).toBe(fake);
    expect(claim()).toEqual(RELEASED);
  });

  it('abortSettlesWaitForDevicePromptly', async () => {
    jest
      .spyOn(
        service as unknown as {
          ensureBlePermissions: () => Promise<boolean>;
        },
        'ensureBlePermissions'
      )
      .mockResolvedValue(true);
    mockBleTransport.listen.mockImplementation(() => ({
      unsubscribe: jest.fn(),
    }));
    const bleCount = () =>
      (service as unknown as { bleDiscoveryRefCount: number })
        .bleDiscoveryRefCount;
    const before = bleCount();

    // No device event ever arrives for this id.
    const abort = new AbortController();
    const waiting = track(
      service.waitForDevice('ble-absent', 15000, abort.signal)
    );
    await jest.advanceTimersByTimeAsync(100);
    expect(waiting.status).toBe('pending');
    expect(bleCount()).toBe(before + 1);

    abort.abort();
    await flushMicrotasks();

    expect(waiting.status).toBe('rejected');
    expect((waiting.error as Error).message).toBe('Connection cancelled');
    expect(bleCount()).toBe(before);
  });
});

describe('discovery leases', () => {
  /** The private per-channel discovery holder counts. */
  const counts = () => {
    const s = service as unknown as {
      bleDiscoveryRefCount: number;
      usbDiscoveryRefCount: number;
    };
    return { ble: s.bleDiscoveryRefCount, usb: s.usbDiscoveryRefCount };
  };
  const setBleEnabled = (enabled: boolean) => {
    (service as unknown as { bleEnabled: boolean }).bleEnabled = enabled;
  };
  const flushMicrotasks = async () => {
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
  };

  let bleSubs: { unsubscribe: jest.Mock }[];
  let usbSubs: { unsubscribe: jest.Mock }[];

  beforeEach(() => {
    jest
      .spyOn(
        service as unknown as {
          ensureBlePermissions: () => Promise<boolean>;
        },
        'ensureBlePermissions'
      )
      .mockResolvedValue(true);
    bleSubs = [];
    usbSubs = [];
    mockBleTransport.listen.mockReset().mockImplementation(() => {
      const sub = { unsubscribe: jest.fn() };
      bleSubs.push(sub);
      return sub;
    });
    mockHidTransport.listen.mockReset().mockImplementation(() => {
      const sub = { unsubscribe: jest.fn() };
      usbSubs.push(sub);
      return sub;
    });
  });

  it('releaseIsIdempotent', async () => {
    const holder = await service.startDiscovery({ ble: false, usb: true });
    const lease = await service.startDiscovery({ ble: false, usb: true });
    expect(counts().usb).toBe(2);

    lease();
    lease();

    expect(counts().usb).toBe(1);
    expect(usbSubs[0].unsubscribe).not.toHaveBeenCalled();
    holder();
    expect(counts().usb).toBe(0);
    expect(usbSubs[0].unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('disabledChannelReleaseDoesNotDropOtherHolder', async () => {
    const holder = await service.startDiscovery({ ble: true, usb: false });
    expect(counts().ble).toBe(1);

    // A lease taken while BLE is disabled holds no BLE count, so its release
    // must not take the other holder's.
    setBleEnabled(false);
    const lease = await service.startDiscovery({ ble: true, usb: false });
    expect(counts().ble).toBe(1);
    lease();

    expect(counts().ble).toBe(1);
    expect(bleSubs[0].unsubscribe).not.toHaveBeenCalled();
    setBleEnabled(true);
    holder();
    expect(counts().ble).toBe(0);
    expect(bleSubs[0].unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('failedStartRollsBack', async () => {
    mockHidTransport.listen.mockImplementationOnce(() => {
      throw new Error('listen failed');
    });

    await expect(
      service.startDiscovery({ ble: false, usb: true })
    ).rejects.toThrow('listen failed');

    expect(counts().usb).toBe(0);
    // The next lease starts discovery again instead of joining a dead count.
    const lease = await service.startDiscovery({ ble: false, usb: true });
    expect(mockHidTransport.listen).toHaveBeenCalledTimes(2);
    expect(counts().usb).toBe(1);
    lease();
    expect(counts().usb).toBe(0);
  });

  it('abortedConnectReleasesOnlyItsOwnScan', async () => {
    const holder = await service.startDiscovery({ ble: true, usb: true });
    expect(counts()).toEqual({ ble: 1, usb: 1 });

    // An unknown BLE device that never appears: connect holds its own BLE
    // scan and waitForDevice scans both channels.
    const abort = new AbortController();
    const outcome = service
      .connect('ble-absent', { transportType: 'ble', signal: abort.signal })
      .then(
        () => null,
        (error: Error) => error
      );
    await jest.advanceTimersByTimeAsync(100);
    expect(counts()).toEqual({ ble: 3, usb: 2 });

    abort.abort();
    await flushMicrotasks();

    expect((await outcome)?.message).toBe('Connection cancelled');
    expect(counts()).toEqual({ ble: 1, usb: 1 });
    expect(bleSubs).toHaveLength(1);
    expect(bleSubs[0].unsubscribe).not.toHaveBeenCalled();
    expect(usbSubs[0].unsubscribe).not.toHaveBeenCalled();
    holder();
    expect(counts()).toEqual({ ble: 0, usb: 0 });
    expect(bleSubs[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(usbSubs[0].unsubscribe).toHaveBeenCalledTimes(1);
  });
});
