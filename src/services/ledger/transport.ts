import { Platform, PermissionsAndroid } from 'react-native';
import type { Permission, PermissionStatus } from 'react-native';
import type Transport from '@ledgerhq/hw-transport';
import type { Subscription as TransportSubscription } from '@ledgerhq/hw-transport';
import type { Device as BleDevice } from 'react-native-ble-plx';
import type { DeviceModelId } from '@ledgerhq/devices';

import {
  LedgerDeviceNotConnectedError,
  LedgerAccountError,
} from '@/types/wallet';
import { ledgerDeviceStorage, LedgerDeviceStorage } from './storage';
import { registerWipeReset, wipeEpoch, wipedSince } from '@/services/wipe/gate';
import { isLedgerSigningInProgress } from '@/services/ledger/signingState';
import { isPermissionDeniedError } from '@/utils/errorMapping';
import { redactError } from '@/utils/logRedaction';

// F-24: Lazy transport-module loaders. The BLE transport pulls in
// react-native-ble-plx + rxjs and the HID transport its own native deps; both
// are only needed once discovery/connect actually runs. Loading them via
// dynamic import (instead of a static top-of-file import) keeps them out of the
// cold-boot eval graph for the ~100% of sessions that never touch a Ledger.
// The resolved module is cached; a failed load resets the cache so a later
// attempt can retry rather than being poisoned by a stale rejection.
type TransportBLEModule =
  typeof import('@ledgerhq/react-native-hw-transport-ble').default;
type TransportHIDModule = typeof import('@ledgerhq/react-native-hid').default;

let transportBlePromise: Promise<TransportBLEModule> | null = null;
let transportHidPromise: Promise<TransportHIDModule> | null = null;

async function loadTransportBLE(): Promise<TransportBLEModule> {
  if (!transportBlePromise) {
    transportBlePromise = import('@ledgerhq/react-native-hw-transport-ble')
      .then((mod) => mod.default)
      .catch((error) => {
        transportBlePromise = null;
        throw error;
      });
  }
  return transportBlePromise;
}

async function loadTransportHID(): Promise<TransportHIDModule> {
  if (!transportHidPromise) {
    transportHidPromise = import('@ledgerhq/react-native-hid')
      .then((mod) => mod.default)
      .catch((error) => {
        transportHidPromise = null;
        throw error;
      });
  }
  return transportHidPromise;
}

// How long a teardown waits for a BLE transport's close(). The library's own
// disconnect timer is 5 s, so an ordinary close still finishes by itself.
const CLOSE_WAIT_MS = 6000;

export type LedgerTransportType = 'ble' | 'usb';

export interface LedgerDeviceInfo {
  id: string;
  name: string;
  type: LedgerTransportType;
  connected: boolean;
  modelId?: DeviceModelId;
  productId?: number;
  vendorId?: number;
  rssi?: number;
  lastSeen: string;
  lastConnected?: string;
}

export interface LedgerPermissionsStatus {
  bluetoothAuthorized: boolean;
  usbAuthorized: boolean;
}

export type LedgerTransportEventMap = {
  deviceDiscovered: LedgerDeviceInfo;
  deviceUpdated: LedgerDeviceInfo;
  deviceRemoved: { id: string };
  connected: LedgerDeviceInfo;
  disconnected: LedgerDeviceInfo | { id: string };
  permissions: LedgerPermissionsStatus;
  error: Error;
};

type LedgerTransportListener<Event extends keyof LedgerTransportEventMap> = (
  payload: LedgerTransportEventMap[Event]
) => void;

interface LedgerDeviceRecord {
  info: LedgerDeviceInfo;
  descriptor?: BleDevice | { vendorId: number; productId: number };
}

interface ConnectOptions {
  timeoutMs?: number;
  transportType?: LedgerTransportType;
  forceReconnect?: boolean;
  /**
   * Ends this call only: once aborted, the call rejects with 'Connection
   * cancelled' at its next check, and its waits end early. Other calls run on.
   */
  signal?: AbortSignal;
}

interface InitializeOptions {
  enableBle?: boolean;
  enableUsb?: boolean;
  autoStartDiscovery?: boolean;
}

/**
 * Ends one discovery hold taken by {@link LedgerTransportService.startDiscovery}.
 * It drops only the channel counts that hold took, and only once, so a holder
 * can never end another holder's discovery.
 */
export type DiscoveryRelease = () => void;

/**
 * Centralizes Ledger transport management for BLE and USB connections.
 * Handles device discovery, permissions, connection lifecycle, and reconnection.
 */
export class LedgerTransportService {
  private static instance: LedgerTransportService;

  private bleSubscription: TransportSubscription | null = null;
  private usbSubscription: TransportSubscription | null = null;
  private currentTransport: Transport | null = null;
  private currentDeviceId: string | null = null;
  // Whether the current transport is BLE, and the claim that committed it.
  private currentIsBle = false;
  private currentClaim = 0;
  // Transports this service closed, per device id, with when. BLE close()
  // queues a disconnect of the shared peripheral five seconds later, and the
  // library cancels it only on the instance it caches; a commit on the same
  // device defuses the rest (cancelQueuedDisconnects).
  private closedTransports = new Map<string, Map<Transport, number>>();
  // Closed BLE transports whose queued disconnect a commit defused. One can
  // come back from the library's cache and be committed again, which re-arms it.
  private defusedTransports = new WeakSet<Transport>();
  private connectingDeviceId: string | null = null;
  private currentDisconnectHandler: ((...args: any[]) => void) | null = null;
  private listeners: {
    [Event in keyof LedgerTransportEventMap]: Set<
      LedgerTransportListener<Event>
    >;
  } = {
    deviceDiscovered: new Set(),
    deviceUpdated: new Set(),
    deviceRemoved: new Set(),
    connected: new Set(),
    disconnected: new Set(),
    permissions: new Set(),
    error: new Set(),
  };

  private devices = new Map<string, LedgerDeviceRecord>();
  private lastPermissions: LedgerPermissionsStatus = {
    bluetoothAuthorized: Platform.OS !== 'android',
    usbAuthorized: Platform.OS !== 'android',
  };
  private healthCheckTimer: ReturnType<typeof setInterval> | null = null;

  // Storage throttling to prevent excessive saves
  private saveThrottleTimers: Map<string, NodeJS.Timeout> = new Map();
  private readonly SAVE_THROTTLE_MS = 1000; // 1 second throttle
  private healthCheckIntervalMs: number = 15000;
  private disposed = false;
  // Guard to avoid races when multiple connect calls happen while scanning
  private isConnecting: boolean = false;
  // Claim token: the latest attempt to claim the connection. Only that attempt
  // clears connectingDeviceId/isConnecting, so a superseded one exiting never
  // drops a newer attempt's claim.
  private connectClaim = 0;
  // Cooldown after a cancel to avoid unstable BLE state
  private lastCancelAt: number | null = null;
  // Global backoff to suppress new connects after cancel/failure
  private backoffUntil: number | null = null;
  private bleDiscoveryRefCount = 0;
  private usbDiscoveryRefCount = 0;
  private bleDiscoveryStartPromise: Promise<void> | null = null;
  private usbDiscoveryStartPromise: Promise<void> | null = null;
  private bleEnabled = true;
  private usbEnabled = true;

  static getInstance(): LedgerTransportService {
    if (!LedgerTransportService.instance) {
      LedgerTransportService.instance = new LedgerTransportService();
    }
    return LedgerTransportService.instance;
  }

  private constructor() {}

  on<Event extends keyof LedgerTransportEventMap>(
    event: Event,
    listener: LedgerTransportListener<Event>
  ): () => void {
    this.listeners[event].add(listener as LedgerTransportListener<any>);
    return () => {
      this.listeners[event].delete(listener as LedgerTransportListener<any>);
    };
  }

  /**
   * Boot-time initialization gate (F-24). Only eagerly initialize the transport
   * when the user has a previously paired Ledger persisted in storage; a user
   * who has never used a Ledger skips transport init entirely, so the BLE/HID
   * modules stay out of the cold-boot eval graph and no health-check interval is
   * started. When persisted devices DO exist we still initialize so their
   * metadata is loaded into the in-memory map BEFORE any getDevices() consumer
   * (rekey/signing via keyManager) reads it. Returns whether init actually ran.
   */
  async initializeIfPersistedDevices(
    options: InitializeOptions = {}
  ): Promise<boolean> {
    const hasPersisted = await ledgerDeviceStorage.hasPersistedDevices();
    if (!hasPersisted) {
      return false;
    }
    await this.initialize(options);
    return true;
  }

  async initialize(options: InitializeOptions = {}): Promise<void> {
    const {
      enableBle = true,
      enableUsb = true,
      autoStartDiscovery = false,
    } = options;

    this.bleEnabled = enableBle;
    this.usbEnabled = enableUsb;

    // Load previously discovered devices from storage. This populates the
    // in-memory device map (metadata only, no live descriptor) so getDevices()
    // consumers see previously paired Ledgers even before discovery/connect.
    await this.loadPersistedDevices();

    // A disabled channel stops scanning; holders keep their counts and
    // release them as usual.
    if (!enableBle) {
      this.stopBleDiscovery();
    }

    if (!enableUsb) {
      this.stopUsbDiscovery();
    }

    // Discovery started here is held for the service's lifetime, so its
    // release is not kept.
    if (autoStartDiscovery) {
      await this.startDiscovery({
        ble: enableBle,
        usb: enableUsb,
      });
    }

    // NOTE (F-24): health monitoring is intentionally NOT started here. It is a
    // no-op whenever no transport is connected, so a permanent boot-time
    // interval just burns a foreground JS wakeup every 15s for every user. It is
    // now started on a successful connect() and stopped on every disconnect
    // path, so a CONNECTED transport is always monitored and nothing else is.
  }

  /**
   * Whether the periodic connection health-check interval is currently running.
   * Exposed so callers/tests can assert monitoring is scoped to a live
   * connection (started on connect, stopped on disconnect).
   */
  isHealthMonitoringActive(): boolean {
    return this.healthCheckTimer !== null;
  }

  getConnectedDevice(): LedgerDeviceInfo | null {
    if (!this.currentDeviceId) {
      return null;
    }
    const record = this.devices.get(this.currentDeviceId);
    return record?.info ?? null;
  }

  getDevices(): LedgerDeviceInfo[] {
    return Array.from(this.devices.values()).map((record) => record.info);
  }

  async connect(
    deviceId: string,
    options: ConnectOptions = {}
  ): Promise<Transport> {
    console.log('Ledger Connect Request:', { deviceId, options });

    if (!deviceId) {
      throw new LedgerDeviceNotConnectedError(
        'A valid Ledger device identifier is required'
      );
    }

    // The call's own signal is its only cancel: an abort ends this call,
    // including while it waits before claiming, and never another call.
    const { signal } = options;
    if (signal?.aborted) {
      throw new Error('Connection cancelled');
    }
    const isCancelled = () => signal?.aborted === true;
    // An abort after this call claimed the connection may leave a BLE open
    // unsettled, so it starts the post-cancel cooldown for the next connect.
    const call = { claimed: false };
    const onAbort = () => {
      console.log('Ledger Connection Cancel Requested');
      if (call.claimed) {
        this.lastCancelAt = Date.now();
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await this.runConnect(deviceId, options, isCancelled, call);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async runConnect(
    deviceId: string,
    options: ConnectOptions,
    isCancelled: () => boolean,
    call: { claimed: boolean }
  ): Promise<Transport> {
    const {
      timeoutMs,
      transportType,
      forceReconnect = false,
      signal,
    } = options;

    // If we recently cancelled a connection, wait a short cooldown to let BLE stack settle
    if (this.lastCancelAt) {
      const since = Date.now() - this.lastCancelAt;
      const cooldownMs = 1500;
      if (since < cooldownMs) {
        const waitMs = cooldownMs - since;
        console.log(
          `Ledger Waiting ${waitMs}ms after recent cancel before connecting`
        );
        await this.delay(waitMs, signal);
        // Leave lastCancelAt for the next connect: this cancel starts a cooldown.
        if (isCancelled()) throw new Error('Connection cancelled');
      }
      this.lastCancelAt = null;
    }

    const record = this.devices.get(deviceId);
    const type = transportType ?? record?.info.type;

    console.log('Ledger Device Record:', { record: record?.info, type });

    if (!type) {
      throw new LedgerDeviceNotConnectedError(
        'Unable to determine transport type for Ledger device'
      );
    }

    if (this.currentTransport && this.currentDeviceId === deviceId) {
      if (!forceReconnect) {
        console.log('Ledger Already Connected, Reusing Transport');
        return this.currentTransport;
      }
      console.log('Ledger Force Reconnect, Disconnecting First');
      await this.disconnect();
      if (isCancelled()) throw new Error('Connection cancelled');
    } else if (this.currentTransport && this.currentDeviceId) {
      console.log('Ledger Switching Devices, Disconnecting Current');
      await this.disconnect();
      if (isCancelled()) throw new Error('Connection cancelled');
    }

    // If any connection is underway but was cancelled, don't block retries
    if (this.isConnecting) {
      console.log('Ledger Connection In Progress, Waiting...');
      await this.waitWhileConnecting((timeoutMs || 30000) / 3, signal);
      if (isCancelled()) throw new Error('Connection cancelled');
      const reused = this.reusable(deviceId, forceReconnect);
      if (reused) {
        console.log('Ledger Reusing Transport After Wait');
        return reused;
      }
    }

    if (this.connectingDeviceId) {
      console.log('Ledger Another Connection In Progress, Waiting...');
      await this.awaitActiveConnection((timeoutMs || 30000) / 3, signal);
      if (isCancelled()) throw new Error('Connection cancelled');
      const reused = this.reusable(deviceId, forceReconnect);
      if (reused) {
        console.log('Ledger Reusing Transport After Wait');
        return reused;
      }
    }

    // A transport another call committed while this one waited, which this
    // call cannot reuse, is closed before claiming so it is never orphaned.
    if (this.currentTransport) {
      console.log('Ledger Transport Committed During Wait, Disconnecting');
      await this.disconnect();
      if (isCancelled()) throw new Error('Connection cancelled');
    }

    this.connectingDeviceId = deviceId;
    this.isConnecting = true;
    const claim = ++this.connectClaim;
    call.claimed = true;
    const releaseClaim = () => {
      if (this.connectClaim === claim) {
        this.connectingDeviceId = null;
        this.isConnecting = false;
      }
    };
    console.log('Ledger Starting Connection Process');

    // Continuous retry mechanism for connection until cancel
    let lastError: Error | null = null;
    const usingBle = type === 'ble';

    // From the claim above, every exit (success, cancel, permission error or a
    // failed discovery start) releases this attempt's claim in the finally
    // below, so a later connect() is never refused or left waiting on it.
    let releaseBleScan: DiscoveryRelease | null = null;
    try {
      if (usingBle) {
        releaseBleScan = await this.startDiscovery({ ble: true, usb: false });
      }

      for (let attempt = 1; ; attempt++) {
        if (isCancelled()) {
          lastError = new Error('Connection cancelled');
          break;
        }
        if (attempt >= 2) {
          // Another call may have connected this device during the retry wait.
          const reused = this.reusable(deviceId, forceReconnect);
          if (reused) {
            console.log('Ledger Reusing Transport Before Retry');
            return reused;
          }
          if (this.isSuperseded(deviceId, claim)) {
            lastError = this.supersededError();
            break;
          }
        }
        try {
          console.log(`Ledger Connection Attempt ${attempt}`);

          // Ensure device is discovered and obtain a fresh descriptor
          let bleDescriptor: BleDevice | string | undefined = undefined;
          if (usingBle) {
            // Give the device longer to appear after being powered on
            const discovered = await this.waitForDevice(
              deviceId,
              12000,
              signal
            );
            if (isCancelled()) {
              lastError = new Error('Connection cancelled');
              break;
            }

            const freshRecord = this.devices.get(deviceId);
            bleDescriptor = freshRecord?.descriptor as
              BleDevice | string | undefined;

            if (!bleDescriptor) {
              if (!discovered) {
                console.log(
                  'Ledger BLE descriptor unavailable; attempting direct open with device id'
                );
              } else {
                console.log(
                  'Ledger BLE descriptor missing after discovery; falling back to device id'
                );
              }
              bleDescriptor = deviceId;
            }
          }
          const transport =
            type === 'ble'
              ? await this.openBleTransport(
                  deviceId,
                  bleDescriptor,
                  isCancelled
                )
              : await this.openUsbTransport(
                  record?.descriptor ||
                    this.createUsbDescriptorFromDeviceInfo(record?.info)
                );

          console.log('Ledger Transport Opened Successfully');

          if (isCancelled()) {
            // If cancelled after transport opened, close it immediately and abort
            await this.closeCancelledOpen(transport, deviceId, usingBle);
            lastError = new Error('Connection cancelled');
            break;
          }

          // Another call committed this device while our open was pending:
          // keep the first commit. A USB duplicate is closed so it is not
          // orphaned; a BLE one is not, because BLE close() schedules a
          // disconnect of the shared physical device (and open(id) can return
          // the committed instance itself).
          const committed = this.currentTransport;
          if (committed && this.currentDeviceId === deviceId) {
            if (transport !== committed && !usingBle) {
              console.log('Ledger Device Already Connected, Closing Duplicate');
              try {
                await transport.close();
              } catch {}
            }
            return committed;
          }

          // Another call committed a different device: the newer claim wins.
          const committedId = this.currentDeviceId;
          if (committed && committedId) {
            if (this.isSuperseded(deviceId, claim)) {
              // Not awaited: its close can wait on the device.
              void this.closeCancelledOpen(transport, deviceId, usingBle);
              lastError = this.supersededError();
              break;
            }
            // No await between this check and the commit below, so the claim
            // on the other transport always succeeds.
            console.log('Ledger Replacing Transport Of Another Device');
            void this.releaseTransport(committed);
            this.markDeviceDisconnected(committedId);
          }

          this.cancelQueuedDisconnects(deviceId, transport);
          this.attachDisconnectListener(transport, deviceId);
          this.currentTransport = transport;
          this.currentDeviceId = deviceId;
          this.currentIsBle = usingBle;
          this.currentClaim = claim;
          releaseClaim();

          // F-24: begin health monitoring only now that a transport is actually
          // connected. Every path that clears currentTransport (explicit
          // disconnect, transport 'disconnect' event, discovery-removed, and the
          // health check's own serious-error disconnect) stops it again, so a
          // CONNECTED transport is never left unmonitored and a disconnected one
          // never keeps the interval alive.
          this.startConnectionHealthMonitoring();

          this.markDeviceConnected(deviceId);
          console.log('Ledger Connection Complete');
          return transport;
        } catch (error) {
          // A cancelled call exits without restarting discovery or waiting.
          if (isCancelled()) {
            lastError = new Error('Connection cancelled');
            break;
          }
          lastError = error instanceof Error ? error : new Error(String(error));
          console.log(
            `Ledger Connection Attempt ${attempt} Failed:`,
            lastError.message
          );

          // Don't retry on permission errors.
          // TASK-41: was two case-sensitive substring tests on `message`, so a
          // lowercase "permission denied" from the BLE stack was retried
          // pointlessly instead of surfacing the Settings prompt.
          if (isPermissionDeniedError(error)) {
            break;
          }

          // Another call may have connected a device while this open was
          // pending. Checked before the restart below: a new BLE scan
          // disconnects every connected Ledger first.
          const reused = this.reusable(deviceId, forceReconnect);
          if (reused) {
            console.log('Ledger Reusing Transport After Failed Open');
            return reused;
          }
          if (this.isSuperseded(deviceId, claim)) {
            lastError = this.supersededError();
            break;
          }

          // Restart BLE discovery to refresh descriptors between attempts
          if (usingBle) {
            releaseBleScan?.();
            releaseBleScan = null;
            releaseBleScan = await this.startDiscovery({
              ble: true,
              usb: false,
            });
          }

          // Wait before next retry
          const delay = 2000;
          console.log(`Ledger Retrying Connection in ${delay}ms...`);
          await this.delay(delay, signal);
        }
      }
      console.log('Ledger Connection Aborted:', lastError?.message);
      throw lastError || new Error('Connection cancelled');
    } finally {
      releaseBleScan?.();
      releaseClaim();
    }
  }

  /**
   * Tear down a transport that is going away: detach its disconnect listener,
   * drop it as the current transport, stop health monitoring, and close it.
   * The shared teardown for {@link disconnect} and the involuntary null-out
   * paths (BLE/USB 'remove', health-check auto-disconnect) — which used to
   * orphan `currentDisconnectHandler` on a dead transport and leak an unclosed
   * transport (TASK-216, follow-up to F-24).
   *
   * ALL shared state (the `current*` fields + the health-check interval) is
   * cleared SYNCHRONOUSLY at claim time — before the first await — and ONLY when
   * `transport` is still `currentTransport`. That gives two guarantees:
   *   - Idempotent per transport: a second involuntary path (or `disconnect()`)
   *     racing the same transport while its `close()` is in flight sees it
   *     already claimed and no-ops instead of double-closing.
   *   - Successor-safe: a new connection that lands while `close()` is pending
   *     is a *different* `currentTransport`, so neither this teardown nor its
   *     caller (which passes the transport it captured before any await) touches
   *     it. Callers that probe across an await (health-check) must pass the
   *     transport they probed, not a re-read of `currentTransport`.
   *
   * The listener is detached synchronously so the leak is fixed even when the
   * caller can't await. Returns a never-rejecting promise so a caller that must
   * await teardown can — or `null` when the transport was already claimed /
   * superseded, so the caller can skip its own follow-up (e.g.
   * `markDeviceDisconnected`). The promise settles with `close()`, over BLE
   * after CLOSE_WAIT_MS at the latest. A failure of `close()`, early or late, is
   * emitted as 'error', never thrown.
   */
  private releaseTransport(transport: Transport): Promise<void> | null {
    // Claim: only the first caller to reach a still-current transport tears it
    // down. A concurrent path — or a stale probe of a now-superseded transport
    // — no-ops here, leaving any successor untouched.
    if (this.currentTransport !== transport) {
      return null;
    }
    const deviceId = this.currentDeviceId;
    const handler = this.currentDisconnectHandler;
    const isBle = this.currentIsBle;
    this.currentTransport = null;
    this.currentDeviceId = null;
    this.currentIsBle = false;
    this.currentClaim = 0;
    this.currentDisconnectHandler = null;
    // F-24: the transport this interval monitored is gone — stop it now.
    this.stopConnectionHealthMonitoring();

    // Detach disconnect listener synchronously if supported, to avoid leaks.
    try {
      if (handler) {
        const anyTransport = transport as any;
        if (typeof anyTransport.off === 'function') {
          anyTransport.off('disconnect', handler);
        } else if (typeof anyTransport.removeListener === 'function') {
          anyTransport.removeListener('disconnect', handler);
        } else if (typeof anyTransport.removeEventListener === 'function') {
          // Mirror the addEventListener fallback used when attaching.
          anyTransport.removeEventListener('disconnect', handler);
        }
      }
    } catch (error) {
      this.emit(
        'error',
        error instanceof Error ? error : new Error(String(error))
      );
    }

    // close() may reject on an already-gone device (and .then() captures a sync
    // throw too); emit, never throw, so fire-and-forget callers stay safe.
    const closing = Promise.resolve()
      .then(() => {
        if (deviceId !== null) this.recordClosedTransport(deviceId, transport);
        return transport.close();
      })
      .catch((error) =>
        this.emit(
          'error',
          error instanceof Error ? error : new Error(String(error))
        )
      );
    // USB close() waits for the exchange in flight, and that wait ends: the
    // user answers or the cable is pulled. Reopening before then could hand the
    // late answer to the next command, so the wait has no bound.
    if (!isBle) return closing;
    // BLE close() waits for that exchange or the library's disconnect timer,
    // and opening the device again can clear the timer, so an exchange that
    // never settles would hold the wait forever. close() itself is not canceled
    // at the bound.
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, CLOSE_WAIT_MS);
      void closing.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async disconnect(): Promise<void> {
    const transport = this.currentTransport;
    const deviceId = this.currentDeviceId;
    if (!transport || !deviceId) {
      return;
    }

    // releaseTransport clears state synchronously; await the close so callers
    // like switchDevice() don't reconnect over a still-closing transport.
    const closing = this.releaseTransport(transport);
    if (closing) {
      await closing;
      // Only mark the device disconnected if a successor hasn't reconnected the
      // SAME device while close() was in flight — otherwise this stale teardown
      // would flag the live device disconnected and emit a spurious
      // 'disconnected' (TASK-216).
      if (this.currentDeviceId !== deviceId) {
        this.markDeviceDisconnected(deviceId);
      }
    }
  }

  async reconnect(options: ConnectOptions = {}): Promise<Transport> {
    if (!this.currentDeviceId) {
      throw new LedgerDeviceNotConnectedError(
        'No Ledger device is currently connected'
      );
    }
    return this.connect(this.currentDeviceId, {
      ...options,
      forceReconnect: true,
    });
  }

  async switchDevice(
    deviceId: string,
    options: ConnectOptions = {}
  ): Promise<Transport> {
    if (this.currentDeviceId === deviceId && this.currentTransport) {
      return this.currentTransport;
    }
    await this.disconnect();
    return this.connect(deviceId, options);
  }

  getTransport(): Transport | null {
    return this.currentTransport;
  }

  private emit<Event extends keyof LedgerTransportEventMap>(
    event: Event,
    payload: LedgerTransportEventMap[Event]
  ): void {
    this.listeners[event].forEach((listener) => {
      try {
        listener(payload);
      } catch (error) {
        console.error(
          `LedgerTransportService listener error for event ${event}:`,
          redactError(error)
        );
      }
    });
  }

  private async startBleDiscovery(): Promise<void> {
    console.log('Ledger startBleDiscovery invoked', {
      alreadySubscribed: Boolean(this.bleSubscription),
      bleEnabled: this.bleEnabled,
    });
    if (this.bleSubscription) {
      return;
    }

    if (!this.bleEnabled) {
      return;
    }

    const permissionGranted = await this.ensureBlePermissions();
    console.log('Ledger BLE permissions status', {
      permissionGranted,
      lastPermissions: this.lastPermissions,
    });
    if (!permissionGranted) {
      this.emit(
        'error',
        new LedgerAccountError(
          'Bluetooth permissions are required for Ledger discovery'
        )
      );
      return;
    }

    const TransportBLE = await loadTransportBLE();
    const supported = await TransportBLE.isSupported().catch((error) => {
      console.log('Ledger BLE support check failed', error);
      return false;
    });
    console.log('Ledger BLE supported?', supported);
    if (!supported) {
      this.emit(
        'error',
        new LedgerAccountError(
          'Bluetooth transport is not supported on this device'
        )
      );
      return;
    }

    console.log('Ledger subscribing to TransportBLE.listen');
    this.bleSubscription = TransportBLE.listen({
      next: (event: unknown) => {
        console.log('Ledger BLE Event', event);
        const { type, descriptor, deviceModel } = event as {
          type: 'add' | 'remove' | 'update';
          descriptor?: BleDevice;
          deviceModel?: { id: DeviceModelId };
        };

        if ((type === 'add' || type === 'update') && descriptor) {
          const info: LedgerDeviceInfo = {
            id: descriptor.id,
            name: descriptor.name ?? 'Ledger Nano',
            type: 'ble',
            connected: this.currentDeviceId === descriptor.id,
            modelId: deviceModel?.id,
            rssi: descriptor.rssi ?? undefined,
            lastSeen: new Date().toISOString(),
            lastConnected: this.devices.get(descriptor.id)?.info.lastConnected,
          };

          this.devices.set(descriptor.id, {
            info,
            descriptor,
          });

          this.emit(
            type === 'add' ? 'deviceDiscovered' : 'deviceUpdated',
            info
          );

          // Persist newly discovered devices
          if (type === 'add') {
            this.saveDeviceToStorage(info);
          }
        }

        if (type === 'remove' && descriptor) {
          this.devices.delete(descriptor.id);
          if (this.currentDeviceId === descriptor.id) {
            // TASK-216: the connected device went away during discovery. Hand
            // the transport to releaseTransport, which clears state, stops the
            // health-check interval, detaches the listener, and closes it.
            // Fire-and-forget: this discovery callback isn't awaited. Runs
            // synchronously with no intervening await, so the claim always
            // succeeds here — signal a disconnect for the connection too (not
            // only 'deviceRemoved' for the discovery list).
            const transport = this.currentTransport;
            if (transport) {
              void this.releaseTransport(transport);
              this.markDeviceDisconnected(descriptor.id);
            }
          }
          this.emit('deviceRemoved', { id: descriptor.id });
        }
      },
      error: (error: unknown) =>
        this.emit(
          'error',
          error instanceof Error ? error : new Error(String(error))
        ),
      complete: () => {
        this.bleSubscription = null;
      },
    });
  }

  private stopBleDiscovery(): void {
    this.bleSubscription?.unsubscribe();
    this.bleSubscription = null;
  }

  private async acquireBleDiscovery(): Promise<void> {
    if (!this.bleEnabled) {
      return;
    }

    this.bleDiscoveryRefCount += 1;

    if (this.bleDiscoveryRefCount > 1) {
      if (this.bleDiscoveryStartPromise) {
        await this.bleDiscoveryStartPromise;
      }
      return;
    }

    if (this.bleSubscription) {
      return;
    }

    this.bleDiscoveryStartPromise = this.startBleDiscovery();
    try {
      await this.bleDiscoveryStartPromise;
    } finally {
      this.bleDiscoveryStartPromise = null;
    }
  }

  private releaseBleDiscovery(): void {
    if (this.bleDiscoveryRefCount === 0) {
      return;
    }

    this.bleDiscoveryRefCount -= 1;

    if (this.bleDiscoveryRefCount === 0) {
      this.stopBleDiscovery();
    }
  }

  private async startUsbDiscovery(): Promise<void> {
    if (this.usbSubscription) {
      return;
    }

    if (!this.usbEnabled) {
      return;
    }

    const TransportHID = await loadTransportHID();
    const supported = await TransportHID.isSupported().catch(() => false);
    this.updatePermissionsStatus({ usbAuthorized: supported });
    if (!supported) {
      this.emit(
        'error',
        new LedgerAccountError('USB transport is not supported on this device')
      );
      return;
    }

    this.usbSubscription = TransportHID.listen({
      next: (event: unknown) => {
        const { type, descriptor, deviceModel } = event as {
          type: 'add' | 'remove';
          descriptor: {
            vendorId: number;
            productId: number;
            productName?: string;
          } & Record<string, any>;
          deviceModel?: { id: DeviceModelId };
        };

        const id = this.getUsbDeviceId(descriptor);

        if (type === 'add') {
          const info: LedgerDeviceInfo = {
            id,
            name: descriptor.productName ?? 'Ledger USB',
            type: 'usb',
            connected: this.currentDeviceId === id,
            modelId: deviceModel?.id,
            productId: descriptor.productId,
            vendorId: descriptor.vendorId,
            lastSeen: new Date().toISOString(),
            lastConnected: this.devices.get(id)?.info.lastConnected,
          };

          this.devices.set(id, {
            info,
            descriptor: {
              vendorId: descriptor.vendorId,
              productId: descriptor.productId,
            },
          });

          this.emit('deviceDiscovered', info);

          // Persist newly discovered USB devices
          this.saveDeviceToStorage(info);
        }

        if (type === 'remove') {
          this.devices.delete(id);
          if (this.currentDeviceId === id) {
            // TASK-216: the connected device went away during discovery. Hand
            // the transport to releaseTransport, which clears state, stops the
            // health-check interval, detaches the listener, and closes it.
            // Fire-and-forget: this discovery callback isn't awaited. Runs
            // synchronously with no intervening await, so the claim always
            // succeeds here — signal a disconnect for the connection too (not
            // only 'deviceRemoved' for the discovery list).
            const transport = this.currentTransport;
            if (transport) {
              void this.releaseTransport(transport);
              this.markDeviceDisconnected(id);
            }
          }
          this.emit('deviceRemoved', { id });
        }
      },
      error: (error: unknown) =>
        this.emit(
          'error',
          error instanceof Error ? error : new Error(String(error))
        ),
      complete: () => {
        this.usbSubscription = null;
      },
    });
  }

  private stopUsbDiscovery(): void {
    this.usbSubscription?.unsubscribe?.();
    this.usbSubscription = null;
  }

  private async acquireUsbDiscovery(): Promise<void> {
    if (!this.usbEnabled) {
      return;
    }

    this.usbDiscoveryRefCount += 1;

    if (this.usbDiscoveryRefCount > 1) {
      if (this.usbDiscoveryStartPromise) {
        await this.usbDiscoveryStartPromise;
      }
      return;
    }

    if (this.usbSubscription) {
      return;
    }

    this.usbDiscoveryStartPromise = this.startUsbDiscovery();
    try {
      await this.usbDiscoveryStartPromise;
    } finally {
      this.usbDiscoveryStartPromise = null;
    }
  }

  private releaseUsbDiscovery(): void {
    if (this.usbDiscoveryRefCount === 0) {
      return;
    }

    this.usbDiscoveryRefCount -= 1;

    if (this.usbDiscoveryRefCount === 0) {
      this.stopUsbDiscovery();
    }
  }

  /**
   * Hold discovery on the requested channels until the returned release runs.
   * A disabled channel is not counted, so its release does not drop it. If a
   * start fails, the hold is released before the error is rethrown.
   */
  async startDiscovery(
    options: { ble?: boolean; usb?: boolean } = {}
  ): Promise<DiscoveryRelease> {
    const { ble = true, usb = true } = options;
    const holdsBle = ble && this.bleEnabled;
    const holdsUsb = usb && this.usbEnabled;

    let released = false;
    const release: DiscoveryRelease = () => {
      if (released) return;
      released = true;
      if (holdsBle) this.releaseBleDiscovery();
      if (holdsUsb) this.releaseUsbDiscovery();
    };

    const tasks: Promise<void>[] = [];
    if (holdsBle) {
      tasks.push(this.acquireBleDiscovery());
    }
    if (holdsUsb) {
      tasks.push(this.acquireUsbDiscovery());
    }

    // Settle every channel's start before a failure releases the hold, so a
    // start still pending never subscribes after its count was dropped.
    const results = await Promise.allSettled(tasks);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (failure) {
      release();
      throw failure.reason;
    }
    return release;
  }

  private async openBleTransport(
    deviceId: string,
    descriptor: BleDevice | string | undefined,
    isCancelled: () => boolean
  ): Promise<Transport> {
    try {
      if (isCancelled()) {
        throw new Error('Connection cancelled');
      }
      const TransportBLE = await loadTransportBLE();
      // Prefer an up-to-date descriptor when available; fallback to deviceId
      const transport = await TransportBLE.open(descriptor ?? deviceId);
      if (isCancelled()) {
        void this.closeCancelledOpen(transport, deviceId, true);
        throw new Error('Connection cancelled');
      }
      return transport;
    } catch (error) {
      this.emit(
        'error',
        error instanceof Error ? error : new Error(String(error))
      );
      throw error;
    }
  }

  private recordClosedTransport(deviceId: string, transport: Transport): void {
    const now = Date.now();
    for (const [id, transports] of this.closedTransports) {
      for (const [closed, closedAt] of transports) {
        if (now - closedAt > 10_000) transports.delete(closed);
      }
      if (transports.size === 0) this.closedTransports.delete(id);
    }

    let transports = this.closedTransports.get(deviceId);
    if (!transports) {
      transports = new Map();
      this.closedTransports.set(deviceId, transports);
    }
    transports.set(transport, now);
  }

  // Defuse the queued disconnect of every other transport closed for this
  // device. The timer is left to run: BLE close() settles on it or on the
  // exchange in flight, so clearing it here could leave close() pending until
  // the device answers. (The library still clears the timer of the instance it
  // caches whenever the device is opened again.) The timer disconnects the
  // peripheral only while the instance reads isConnected, so that is cleared
  // instead.
  private cancelQueuedDisconnects(
    deviceId: string,
    committed: Transport
  ): void {
    const ble = committed as { isConnected?: boolean };
    if (this.defusedTransports.has(committed)) {
      // Back from the library's cache: its own later close must disconnect.
      this.defusedTransports.delete(committed);
      ble.isConnected = true;
    }

    const transports = this.closedTransports.get(deviceId);
    if (!transports) return;

    for (const transport of transports.keys()) {
      if (transport === committed) continue;
      const closed = transport as { isConnected?: boolean };
      if (closed.isConnected === true) {
        closed.isConnected = false;
        this.defusedTransports.add(transport);
      }
    }
    this.closedTransports.delete(deviceId);
  }

  // Close a transport a cancelled or superseded connect opened, unless it is
  // the committed one or, over BLE, shares the committed device: BLE close()
  // schedules a disconnect of the physical device, which would drop the
  // committed link.
  private async closeCancelledOpen(
    transport: Transport,
    deviceId: string,
    ble: boolean
  ): Promise<void> {
    if (transport === this.currentTransport) return;
    if (ble && this.currentTransport && this.currentDeviceId === deviceId) {
      return;
    }
    try {
      this.recordClosedTransport(deviceId, transport);
      await transport.close();
    } catch {}
  }

  private async openUsbTransport(
    descriptor?: LedgerDeviceRecord['descriptor']
  ): Promise<Transport> {
    const usbDescriptor = descriptor as
      { vendorId: number; productId: number } | undefined;
    if (!usbDescriptor) {
      throw new LedgerDeviceNotConnectedError(
        'USB descriptor missing for Ledger device'
      );
    }

    try {
      const TransportHID = await loadTransportHID();
      const transport = await TransportHID.open(usbDescriptor);
      return transport;
    } catch (error) {
      this.emit(
        'error',
        error instanceof Error ? error : new Error(String(error))
      );
      throw error;
    }
  }

  private markDeviceConnected(deviceId: string): void {
    const record = this.devices.get(deviceId);
    if (!record) {
      return;
    }

    const info: LedgerDeviceInfo = {
      ...record.info,
      connected: true,
      lastConnected: new Date().toISOString(),
    };

    this.devices.set(deviceId, { ...record, info });
    this.emit('connected', info);

    // Persist connection information
    this.saveDeviceToStorage(info);
    this.updateDeviceLastConnected(deviceId);
  }

  private markDeviceDisconnected(deviceId: string): void {
    const record = this.devices.get(deviceId);
    if (!record) {
      this.emit('disconnected', { id: deviceId });
      return;
    }

    const info: LedgerDeviceInfo = {
      ...record.info,
      connected: false,
    };

    this.devices.set(deviceId, { ...record, info });
    this.emit('disconnected', info);
  }

  private attachDisconnectListener(
    transport: Transport,
    deviceId: string
  ): void {
    const handler = () => {
      // TASK-216: route the live-transport branch through the shared teardown so
      // a transport-initiated disconnect ALSO detaches this listener and closes
      // the transport (releasing native BLE/HID resources) — not just clears
      // state. releaseTransport is successor-safe: it no-ops if a same-device
      // reconnect already replaced this transport, so a stale/repeated callback
      // from the dead transport can't clobber the live successor. (F-24 stopped
      // the health interval here; that now happens inside releaseTransport.)
      // Mark disconnected only when we claimed the live transport: any successor
      // takeover routes through releaseTransport/disconnect(), which detaches
      // this very handler and marks the device, so a superseded callback should
      // stay silent.
      if (this.releaseTransport(transport) !== null) {
        this.markDeviceDisconnected(deviceId);
      }
    };
    this.currentDisconnectHandler = handler;
    const anyTransport = transport as any;
    try {
      if (typeof anyTransport.on === 'function') {
        anyTransport.on('disconnect', handler);
      } else if (typeof anyTransport.addListener === 'function') {
        anyTransport.addListener('disconnect', handler);
      } else if (typeof anyTransport.addEventListener === 'function') {
        anyTransport.addEventListener('disconnect', handler);
      } else {
        console.log('Ledger Transport disconnect listener not supported');
      }
    } catch (e) {
      console.log('Ledger attachDisconnectListener error:', e);
    }
  }

  /**
   * The current transport when it is for `deviceId` and the caller did not ask
   * for a fresh connection; otherwise null.
   */
  private reusable(deviceId: string, force: boolean): Transport | null {
    if (this.currentTransport && this.currentDeviceId === deviceId && !force) {
      return this.currentTransport;
    }
    return null;
  }

  /**
   * Whether a newer claim than `claim` committed another device than
   * `deviceId`. Compared with the claim that committed, not the latest one
   * issued, which may since have been canceled or have failed.
   */
  private isSuperseded(deviceId: string, claim: number): boolean {
    return (
      this.currentTransport !== null &&
      this.currentDeviceId !== deviceId &&
      this.currentClaim > claim
    );
  }

  /** Ends a connect that lost to a newer one for another device. */
  private supersededError(): Error {
    return new LedgerDeviceNotConnectedError(
      'Another Ledger device was connected instead.'
    );
  }

  /**
   * Resolve after `ms`, or as soon as `signal` aborts (at once if it already
   * has). Never rejects: the caller checks the signal afterwards.
   */
  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async awaitActiveConnection(
    timeoutMs: number = 30000,
    signal?: AbortSignal
  ): Promise<void> {
    if (!this.connectingDeviceId && !this.isConnecting) {
      return;
    }
    let elapsed = 0;
    const step = 150;
    while (
      (this.connectingDeviceId || this.isConnecting) &&
      elapsed < timeoutMs &&
      !signal?.aborted
    ) {
      await this.delay(step, signal);
      elapsed += step;
    }
  }

  private async waitWhileConnecting(
    timeoutMs: number = 30000,
    signal?: AbortSignal
  ): Promise<void> {
    if (!this.isConnecting) {
      return;
    }
    let elapsed = 0;
    const step = 150;
    while (this.isConnecting && elapsed < timeoutMs && !signal?.aborted) {
      await this.delay(step, signal);
      elapsed += step;
    }
  }

  private async ensureBlePermissions(): Promise<boolean> {
    if (Platform.OS !== 'android') {
      this.updatePermissionsStatus({ bluetoothAuthorized: true });
      return true;
    }

    try {
      const sdkVersion =
        typeof Platform.Version === 'number'
          ? Platform.Version
          : parseInt(String(Platform.Version), 10) || 0;

      const permissions: Permission[] = [];

      if (sdkVersion >= 31) {
        permissions.push(
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT
        );
        if (sdkVersion < 33) {
          permissions.push(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
        }
      } else {
        permissions.push(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
      }

      if (permissions.length === 0) {
        this.updatePermissionsStatus({ bluetoothAuthorized: true });
        return true;
      }

      const results = await PermissionsAndroid.requestMultiple(permissions);
      console.log('Ledger BLE permission request results', { results });
      const typedResults = results as Record<Permission, PermissionStatus>;
      const granted = permissions.every(
        (permission) =>
          typedResults[permission] === PermissionsAndroid.RESULTS.GRANTED
      );

      this.updatePermissionsStatus({ bluetoothAuthorized: granted });
      console.log('Ledger BLE permissions granted?', granted);
      return granted;
    } catch (error) {
      this.emit(
        'error',
        error instanceof Error ? error : new Error(String(error))
      );
      this.updatePermissionsStatus({ bluetoothAuthorized: false });
      return false;
    }
  }

  private updatePermissionsStatus(
    update: Partial<LedgerPermissionsStatus>
  ): void {
    this.lastPermissions = {
      ...this.lastPermissions,
      ...update,
    };
    this.emit('permissions', this.lastPermissions);
  }

  private getUsbDeviceId(descriptor: {
    productId: number;
    vendorId: number;
    productName?: string;
  }): string {
    return `${descriptor.vendorId}:${descriptor.productId}`;
  }

  /**
   * Wait for a specific device to be discovered within a timeout. An abort of
   * `signal` ends the wait at once with 'Connection cancelled'; an already
   * aborted signal rejects before discovery starts.
   */
  async waitForDevice(
    deviceId: string,
    timeoutMs: number = 15000,
    signal?: AbortSignal
  ): Promise<LedgerDeviceInfo | null> {
    if (signal?.aborted) {
      throw new Error('Connection cancelled');
    }
    const existing = this.devices.get(deviceId)?.info;
    // Return immediately only if the device is already connected
    if (existing && existing.connected) return existing;

    const record = this.devices.get(deviceId);
    const shouldScanBle =
      this.bleEnabled && (!record || record.info.type !== 'usb');
    const shouldScanUsb =
      this.usbEnabled && (!record || record.info.type !== 'ble');

    const releaseScan = await this.startDiscovery({
      ble: shouldScanBle,
      usb: shouldScanUsb,
    });

    try {
      if (signal?.aborted) {
        throw new Error('Connection cancelled');
      }
      // If discovery immediately refreshes a cached record, use it
      const refreshed = this.devices.get(deviceId);
      if (refreshed?.info && (!shouldScanBle || refreshed.descriptor)) {
        console.log('Ledger waitForDevice using refreshed record', {
          deviceId,
          fromCache: true,
          hasDescriptor: Boolean(refreshed.descriptor),
        });
        return refreshed.info;
      }

      console.log('Ledger waitForDevice start', {
        deviceId,
        timeoutMs,
        shouldScanBle,
        shouldScanUsb,
      });

      return await new Promise<LedgerDeviceInfo | null>((resolve, reject) => {
        const cleanupCallbacks: (() => void)[] = [];
        const cleanup = () => {
          while (cleanupCallbacks.length) {
            const fn = cleanupCallbacks.pop();
            try {
              fn?.();
            } catch {}
          }
        };

        const onMatch = (
          info: LedgerDeviceInfo,
          source: 'discovered' | 'updated'
        ) => {
          if (info.id !== deviceId) {
            return;
          }
          console.log('Ledger waitForDevice matched device event', {
            deviceId,
            eventType: source,
          });
          cleanup();
          resolve(info);
        };

        cleanupCallbacks.push(
          this.on('deviceDiscovered', (info) => onMatch(info, 'discovered')),
          this.on('deviceUpdated', (info) => onMatch(info, 'updated'))
        );

        const timer = setTimeout(() => {
          console.log('Ledger waitForDevice timeout', { deviceId });
          cleanup();
          resolve(null);
        }, timeoutMs);

        cleanupCallbacks.push(() => clearTimeout(timer));

        if (signal) {
          const onAbort = () => {
            console.log('Ledger waitForDevice cancelled', { deviceId });
            cleanup();
            reject(new Error('Connection cancelled'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
          cleanupCallbacks.push(() =>
            signal.removeEventListener('abort', onAbort)
          );
        }
      });
    } finally {
      releaseScan();
    }
  }

  /**
   * Start periodic health checks to ensure the active transport remains responsive.
   */
  startConnectionHealthMonitoring(
    intervalMs: number = this.healthCheckIntervalMs
  ): void {
    if (this.healthCheckTimer) {
      return;
    }
    this.healthCheckIntervalMs = intervalMs;
    this.healthCheckTimer = setInterval(() => {
      // Fire and forget; internal errors are emitted
      this.checkConnectionHealth().catch(() => {
        // Swallow; errors are emitted via this.emit('error', ...)
      });
    }, this.healthCheckIntervalMs);
  }

  /**
   * Stop periodic health checks.
   */
  stopConnectionHealthMonitoring(): void {
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }
  }

  /**
   * Probes the active transport by requesting Ledger app/version info.
   * Marks the device disconnected on failure.
   */
  private async checkConnectionHealth(): Promise<void> {
    if (!this.currentTransport || !this.currentDeviceId) {
      return;
    }

    // Skip health check if signing is in progress to prevent race conditions
    if (isLedgerSigningInProgress()) {
      console.log('⏭️ SKIPPING health check - signing in progress');
      return;
    }

    // F-24: the 5s race timeout must be cleared once the race settles. If the
    // APDU wins, the timer would otherwise self-expire ~5s later — a stray,
    // uncollected timer per check (4/min) for the whole connected session.
    let raceTimer: ReturnType<typeof setTimeout> | undefined;
    // TASK-216: snapshot the transport (and its device) we probe so that, if it
    // fails, we tear down THIS transport and mark THIS device — not whatever is
    // current after the await (a successor may have connected while this probe
    // was in flight). Declared out here so the catch block can reach them.
    const probedTransport = this.currentTransport;
    const probedDeviceId = this.currentDeviceId;
    try {
      // APDU: get app and version (same as used by Algorand app service)
      // Use shorter timeout for health checks to avoid blocking
      const timeout = new Promise((_, reject) => {
        raceTimer = setTimeout(
          () => reject(new Error('Health check timeout')),
          5000
        );
      });

      const healthCheck = probedTransport.send(0xb0, 0x01, 0x00, 0x00);

      await Promise.race([healthCheck, timeout]);
      // console.log('Ledger Health Check: OK'); // Only log failures to reduce noise
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      console.log('Ledger Health Check Failed:', errorMsg);

      // Only disconnect on serious errors, not temporary communication issues
      if (
        errorMsg.includes('disconnected') ||
        errorMsg.includes('Device not found') ||
        errorMsg.includes('Connection lost') ||
        errorMsg.includes('Invalid channel')
      ) {
        console.log('Ledger Health Check: Disconnecting due to serious error');
        this.emit(
          'error',
          error instanceof Error ? error : new Error(String(error))
        );

        // Consider the probed transport unhealthy; tear it down and notify.
        // TASK-216: releaseTransport detaches the listener, clears state, stops
        // the interval, and closes it — but only if `probedTransport` is still
        // current. Mark the probed device disconnected ONLY when we actually
        // claimed the live transport. If a concurrent teardown (disconnect /
        // discovery 'remove') or a device switch superseded this probe, that
        // path already marked the device — and connect() always disconnect()s
        // the old device before switching — so re-marking here would only emit
        // a duplicate 'disconnected'.
        const claimed = this.releaseTransport(probedTransport) !== null;
        if (claimed && probedDeviceId) {
          this.markDeviceDisconnected(probedDeviceId);
        }
      } else {
        // Log but don't disconnect for temporary issues
        console.log(
          'Ledger Health Check: Temporary communication issue, not disconnecting'
        );
      }
    } finally {
      // F-24: always clear the race timeout, whether the APDU won (timer still
      // pending) or the timeout itself fired (already settled — a no-op).
      if (raceTimer) {
        clearTimeout(raceTimer);
      }
    }
  }

  /**
   * Remove all listeners registered on this service.
   */
  removeAllListeners(): void {
    (Object.keys(this.listeners) as (keyof LedgerTransportEventMap)[]).forEach(
      (event) => {
        this.listeners[event].clear();
      }
    );
  }

  /**
   * Load previously discovered devices from storage
   */
  private async loadPersistedDevices(): Promise<void> {
    const epoch = wipeEpoch();
    try {
      const persistedDevices = await ledgerDeviceStorage.loadDevices();
      // TASK-492: begun before or during a wipe, the list is the previous
      // wallet's; the reset already emptied the map.
      if (wipedSince(epoch)) return;
      console.log(`Loaded ${persistedDevices.length} persisted Ledger devices`);

      // Convert persisted devices to device records and add to memory
      for (const persisted of persistedDevices) {
        const deviceInfo = LedgerDeviceStorage.toDeviceInfo(persisted);
        this.devices.set(deviceInfo.id, {
          info: deviceInfo,
          // No descriptor since device is not currently discovered
        });

        // Emit as discovered so UI can show persisted devices
        this.emit('deviceDiscovered', deviceInfo);
      }
    } catch (error) {
      console.error(
        'Failed to load persisted Ledger devices:',
        redactError(error)
      );
      // Don't throw - app should continue even if persistence fails
    }
  }

  /**
   * Save device info to persistent storage with throttling to prevent spam
   */
  private async saveDeviceToStorage(
    deviceInfo: LedgerDeviceInfo
  ): Promise<void> {
    const deviceId = deviceInfo.id;

    // Clear any existing timer for this device
    const existingTimer = this.saveThrottleTimers.get(deviceId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    // Set a new timer to save after the throttle period
    const timer = setTimeout(async () => {
      try {
        await ledgerDeviceStorage.saveDevice(deviceInfo);
        this.saveThrottleTimers.delete(deviceId);
      } catch (error) {
        console.error('Failed to persist Ledger device:', redactError(error));
        this.saveThrottleTimers.delete(deviceId);
        // Don't throw - persistence failures shouldn't break functionality
      }
    }, this.SAVE_THROTTLE_MS);

    this.saveThrottleTimers.set(deviceId, timer);
  }

  /**
   * Update last connected timestamp in storage
   */
  private async updateDeviceLastConnected(deviceId: string): Promise<void> {
    try {
      await ledgerDeviceStorage.updateLastConnected(deviceId);
    } catch (error) {
      console.error(
        'Failed to update last connected timestamp:',
        redactError(error)
      );
      // Don't throw - persistence failures shouldn't break functionality
    }
  }

  /**
   * Create USB descriptor from persisted device info for connection
   */
  private createUsbDescriptorFromDeviceInfo(
    deviceInfo?: LedgerDeviceInfo
  ): { vendorId: number; productId: number } | undefined {
    if (
      !deviceInfo ||
      deviceInfo.type !== 'usb' ||
      !deviceInfo.vendorId ||
      !deviceInfo.productId
    ) {
      return undefined;
    }
    return {
      vendorId: deviceInfo.vendorId,
      productId: deviceInfo.productId,
    };
  }

  /**
   * TASK-492: forget the known devices without persisting, and cancel every
   * pending device save so none lands after a wipe. Connections and listeners
   * are left alone.
   */
  resetForWipe(): void {
    for (const timer of this.saveThrottleTimers.values()) {
      clearTimeout(timer);
    }
    this.saveThrottleTimers.clear();
    this.devices.clear();
  }

  /**
   * Dispose the transport service: stop discovery, disconnect, clear devices and listeners.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.stopConnectionHealthMonitoring();
    this.stopBleDiscovery();
    this.stopUsbDiscovery();
    await this.disconnect();
    this.devices.clear();
    this.removeAllListeners();
    this.connectingDeviceId = null;

    // Clear all pending save timers
    for (const timer of this.saveThrottleTimers.values()) {
      clearTimeout(timer);
    }
    this.saveThrottleTimers.clear();
  }
}

export const ledgerTransportService = LedgerTransportService.getInstance();

registerWipeReset('ledger-devices', () =>
  ledgerTransportService.resetForWipe()
);
