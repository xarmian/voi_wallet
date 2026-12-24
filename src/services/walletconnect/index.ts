import { ISignClient, SignClientTypes } from '@walletconnect/types';
import {
  getSdkError,
  buildApprovedNamespaces,
  parseExpirerTarget,
} from '@walletconnect/utils';
import { EventEmitter } from 'events';
import { Platform } from 'react-native';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { detectPlatform, isMobile } from '@/platform/detection';
import { WalletConnectClient } from './client';
import { sweepWalletConnectMessageStore } from './messagesRetention';
import { markWipeResidue, sweepWipeResidue } from './wipeResidue';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountMetadata } from '@/types/wallet';
import {
  WalletConnectSession,
  SessionProposal,
  WalletConnectRequestEvent,
} from './types';
import {
  formatAccountAddress,
  sanitizeMetadata,
  isSessionExpired,
  getProposalChains,
  resolveProposalEligibility,
  isProposalUnofferable,
  normalizeV1Metadata,
  parseAccountAddress,
  advertisedMethods,
  algorandNamespaceChains,
} from './utils';
import { DEFAULT_NAMESPACES } from './config';
import { readVerifyContext } from './verifyContext';
import { useExperimentalStore } from '@/store/experimentalStore';
import {
  isRestorableV1Session,
  WalletConnectV1Event,
  type WalletConnectV1LegacyPersistedSession,
} from '@/services/walletconnect/v1/types';
import { WalletConnectV1Client } from '@/services/walletconnect/v1';
import {
  WC_V1_SESSION_STORAGE_KEY,
  resolveV1Chain,
} from '@/services/walletconnect/v1/config';
import { redactSensitiveForLog, redactError } from '@/utils/logRedaction';
import {
  isWipeWindowOpen,
  registerWipeReset,
  wipeEpoch,
  wipedSince,
  wipeWindowClosed,
} from '@/services/wipe/gate';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import { withTimeout } from '@/utils/withTimeout';
import {
  readSessionKey,
  writeSessionKey,
  isValidV1SessionKey,
} from '@/services/walletconnect/v1/sessionKeyStore';
import {
  deleteV1Session,
  deleteV1Sessions,
  topicFromStorageKey,
} from '@/services/walletconnect/v1/sessionCleanup';

/**
 * Latched the first time `WalletConnectService.initialize()` is entered, and
 * never cleared (PLAN-324 DR-2).
 *
 * Deliberately NOT the service's own `initialized` flag and not
 * `WalletConnectClient`'s either: `WalletConnectClient.disconnect()` resets the
 * client's flag (`client.ts`) while the SDK's global `Core` singleton survives
 * it, so a later re-init would otherwise run a "pre-init" sweep against a WARM
 * Core — whose in-memory `MessageTracker` would clobber whatever we wrote on
 * its next persist. Module scope, because "once per process" is exactly the
 * scope of the SDK global this protects.
 */
let hasEverInitialized = false;

/** The longest a wipe holds the WalletConnect purge to tell the dApps. */
export const DAPP_NOTICE_TIMEOUT_MS = 2000;

/** Only a new JS runtime can make a Core that lived through a wipe usable. */
let restartRequired = false;

export class WalletConnectRestartRequiredError extends Error {
  constructor() {
    super('Restart the app to connect to dApps again.');
    this.name = 'WalletConnectRestartRequiredError';
  }
}

export class WalletConnectUnsupportedChainError extends Error {
  constructor() {
    super(
      "This dApp asked to connect on a network Voi Wallet doesn't support."
    );
    this.name = 'WalletConnectUnsupportedChainError';
  }
}

/** The single in-flight (or settled) sweep every initializer awaits. */
let retentionSweep: Promise<void> | null = null;

/**
 * Where `@walletconnect/core` parks its PROCESS-global `Core`
 * (`core.ts` `setGlobalCore`: ``globalThis[`_walletConnectCore_${prefix}`]``,
 * with an empty prefix here because this app passes no storage options).
 */
const WC_GLOBAL_CORE_KEY = '_walletConnectCore_';

/**
 * True once the SDK's global `Core` exists — at which point a raw write to the
 * message keys is already unsafe (its `MessageTracker` rewrites both wholesale
 * on the next message), so the sweep must not run.
 *
 * The module latch alone is not enough: it lives in JS module scope, which a
 * Fast Refresh reload resets, while the Core on `globalThis` survives.
 */
function isCoreAlreadyConstructed(): boolean {
  try {
    return (
      (globalThis as unknown as Record<string, unknown>)[WC_GLOBAL_CORE_KEY] !=
      null
    );
  } catch {
    return false;
  }
}

/**
 * Start the once-per-process retention sweep, and return the promise callers
 * must await before Core is constructed.
 *
 * Everything up to the assignment is SYNCHRONOUS on purpose (DR-2): two
 * concurrent `initialize()` calls interleave only at an `await`, so by
 * assigning `retentionSweep` before the first one, the second caller finds the
 * same promise and neither can reach `client.initialize()` while the sweep is
 * still writing.
 *
 * Returns `null` off-native (DR-7): the sweep assumes the React Native
 * key-value adapter's raw 1:1 AsyncStorage keys, which is unverified on
 * web/extension, so those targets simply skip it — nothing else changes there.
 */
function beginRetentionSweep(): Promise<void> | null {
  if (!hasEverInitialized) {
    hasEverInitialized = true;
    if (isMobile() && !isCoreAlreadyConstructed()) {
      // The sweep body is deferred by one microtask so that `retentionSweep` is
      // filled in BEFORE any of it runs: nothing, however re-entrant, can find
      // the latch set and the slot still empty.
      //
      // TASK-469: a first start during a wipe sweeps only once the wipe has
      // settled; before that its rewrite of the stored messages could land
      // after the wipe removed them.
      const startedDuringWipe = isWipeWindowOpen();
      retentionSweep = (
        startedDuringWipe ? wipeWindowClosed() : Promise.resolve()
      )
        .then(async () => {
          // Re-check at the moment of execution, not just at scheduling: Core
          // may have been constructed in between. From here on every service
          // initializer is parked on this promise, so nothing else can reach
          // `client.initialize()` while the sweep writes.
          if (isCoreAlreadyConstructed()) return;
          const residue = await Promise.resolve()
            .then(() => sweepWipeResidue())
            .catch(() => 'failed' as const);
          if (residue === 'failed') restartRequired = true;
          if (isCoreAlreadyConstructed()) return;
          return sweepWalletConnectMessageStore();
        })
        .then(
          () => undefined,
          (error) => {
            // The sweep already swallows its own failures; this is the backstop
            // that guarantees a rejection can never fail WalletConnect init.
            console.warn(
              'WalletConnect retention sweep rejected:',
              redactError(error)
            );
          }
        );
    }
  }
  return retentionSweep;
}

export class WalletConnectService extends EventEmitter {
  private static instance: WalletConnectService;
  private client: WalletConnectClient;
  private activeSessions: Map<string, WalletConnectSession> = new Map();
  private initialized = false;
  /** The in-flight `initialize()`, so concurrent callers share one run. */
  private initializing: Promise<void> | null = null;

  static getInstance(): WalletConnectService {
    if (!WalletConnectService.instance) {
      const instance = new WalletConnectService();
      WalletConnectService.instance = instance;
      registerWipeReset('walletconnect', () => instance.purgeLocalForWipe());
    }
    return WalletConnectService.instance;
  }

  /**
   * Remove every WalletConnect session, proposal, request, pairing,
   * key, expiry, history record, relay message and relay subscription (active,
   * pending or cached for a reconnect) from this device, through the SDK's
   * own stores. The relay close is not awaited.
   *
   * With the relay connected, each v2 dApp is first told that its session
   * ended, best effort (see tellDappsForWipe). The notice needs the session
   * keys the purge removes, so the relay close and the purge wait for it, at
   * most DAPP_NOTICE_TIMEOUT_MS. The app's own session list and the marker for
   * the next launch do not wait. Otherwise nothing waits on the network and no
   * dApp is told.
   *
   * The app's session list is emptied synchronously, and so are the SDK stores
   * in memory when there is no dApp to tell and no start to wait for (each
   * store drops its entry before it persists). The returned promise settles
   * when the emptied stores have been written, so the wipe's storage sweep
   * runs after them.
   *
   * A Core that lived through a wipe is never started, paired or approved on
   * again, is given no answer to send, and none of its events reach the app.
   * The app restarts after a finished wipe is acknowledged; the next launch
   * removes every WalletConnect SDK record before a Core starts. Until the
   * restart the old Core may still use the network on its own: telemetry (the
   * event client has no public stop), a relay reconnect the SDK makes after a
   * network change, and an answer the SDK was already sending when the wipe
   * started (it can publish once the SDK's own checks finish). What it writes
   * then is SDK records, which that sweep removes.
   *
   * An initialize() under way restores the stored sessions into the SDK and
   * then loads them here, so the purge waits for it (bounded) and purges what
   * it loaded. A timeout rejects and the wipe reports incomplete; the purge
   * still runs when that late start finishes, so what it restores does not
   * stay live (see purgeWhenStartSettles). An initialize() that starts during
   * the wipe waits for the wipe to settle (see runInitialization), so it finds
   * nothing to restore if no Core existed when the purge ran.
   */
  purgeLocalForWipe(): Promise<void> {
    if (isCoreAlreadyConstructed()) restartRequired = true;
    const starting = this.initializing;
    const told = starting ? null : this.tellDappsForWipe();
    if (told) {
      this.forgetLocalSessions();
      const marked = this.noteCoreThroughWipe();
      const purged = told.then(() => {
        this.closeRelayForWipe();
        return this.purgeClient();
      });
      // Both settle before a failure of either is reported: the storage sweep
      // must not run ahead of a purge still held by the notice.
      return Promise.allSettled([marked, purged])
        .then(() => Promise.all([marked, purged]))
        .then(() => undefined);
    }
    this.closeRelayForWipe();
    this.forgetLocalSessions();
    if (!starting)
      return Promise.all([this.noteCoreThroughWipe(), this.purgeClient()]).then(
        () => undefined
      );
    return withTimeout(
      starting.catch(() => undefined),
      WRITE_TIMEOUT_MS,
      () => {
        // Called only when the deadline fires, i.e. the start has not settled:
        // the purge below never runs for it, so nothing is purged twice.
        this.purgeWhenStartSettles(starting);
        return new Error('WalletConnect start did not finish');
      }
    ).then(() => {
      // Again: a start that settled after the first close reopened the relay.
      this.closeRelayForWipe();
      this.forgetLocalSessions();
      return Promise.all([this.noteCoreThroughWipe(), this.purgeClient()]).then(
        () => undefined
      );
    });
  }

  /**
   * Tell every connected v2 dApp that its session ended. Null when there is
   * nobody to tell or no open relay to tell them through. The promise never
   * rejects and settles when every disconnect has, or at the deadline. A
   * disconnect that settles later closes the relay again: its publish and
   * unsubscribe can reopen it.
   */
  private tellDappsForWipe(): Promise<void> | null {
    try {
      if (!this.client.isInitialized()) return null;
      if (this.client.getCore().relayer.connected !== true) return null;
      const signClient = this.client.getProvider().client;
      const topics = [...signClient.session.keys];
      if (topics.length === 0) return null;
      const reason = getSdkError('USER_DISCONNECTED');
      let late = false;
      const notices = topics.map(async (topic) => {
        try {
          await signClient.disconnect({ topic, reason });
        } catch {
          // Best effort: a dApp that cannot be told does not stop the wipe.
        }
        if (late) this.closeRelayForWipe();
      });
      return withTimeout(Promise.all(notices), DAPP_NOTICE_TIMEOUT_MS, () => {
        late = true;
        return new Error('WalletConnect dApp notice timed out');
      }).then(
        () => undefined,
        () => undefined
      );
    } catch {
      return null;
    }
  }

  /**
   * Purge again once a start the wipe stopped waiting for settles: a start
   * that finishes restores the wiped sessions into the SDK, `activeSessions`
   * and the v1 bridge. Registered at the timeout directly on the start's own
   * promise, so it runs before anything that starts awaiting that start after
   * the timeout. A `pair()` already waiting resumes first; it refuses on its
   * own wipe check. A Core that lived through the wipe is never started,
   * paired or approved on again, even if the start rejected. After a finished
   * wipe is acknowledged the app restarts, and the next launch removes every
   * WalletConnect SDK record before a Core starts. Until restart the old Core
   * may still use the network on its own (see purgeLocalForWipe). This purge
   * is not awaited by the wipe, which has already reported the timeout; a
   * failure here is logged.
   */
  private purgeWhenStartSettles(starting: Promise<void>): void {
    const purge = () => {
      this.closeRelayForWipe();
      this.forgetLocalSessions();
      return Promise.all([this.noteCoreThroughWipe(), this.purgeClient()]).then(
        () => undefined
      );
    };
    void starting.then(purge, purge).catch((error: unknown) => {
      console.warn(
        'WalletConnect purge after a late start rejected:',
        redactError(error)
      );
    });
  }

  /**
   * Refuse any answer from a Core that lived through a wipe, and any answer
   * prepared before a wipe that ran since `epoch`.
   */
  private refuseAfterWipe(epoch: number): void {
    if (restartRequired || wipedSince(epoch))
      throw new WalletConnectRestartRequiredError();
  }

  private noteCoreThroughWipe(): Promise<void> {
    if (!isCoreAlreadyConstructed()) return Promise.resolve();
    restartRequired = true;
    return isMobile() ? markWipeResidue() : Promise.resolve();
  }

  /**
   * Close the relay of the current Core, even one whose provider failed to
   * initialize, without waiting, and stop its heartbeat: on each pulse the
   * publisher retries its queued publishes, which reconnects the relay. Called
   * again at every point where the SDK may have reopened the relay or restarted
   * the heartbeat since (a start or an SDK pairing that settled after the last
   * close): the SDK's connect clears its explicit-close flag, and closing a
   * closed transport or stopping a stopped heartbeat is harmless.
   */
  private closeRelayForWipe(): void {
    try {
      const core = this.client.isInitialized()
        ? this.client.getCore()
        : (globalThis as unknown as Record<string, unknown>)[
            WC_GLOBAL_CORE_KEY
          ];
      if (!core) return;
      const heartbeat = (core as { heartbeat?: { stop?: unknown } }).heartbeat;
      try {
        if (typeof heartbeat?.stop === 'function') heartbeat.stop();
      } catch {
        // A heartbeat that cannot stop must not keep the relay open.
      }
      const relayer = (core as { relayer?: { transportClose?: unknown } })
        .relayer;
      if (typeof relayer?.transportClose === 'function') {
        void withTimeout(
          Promise.resolve(relayer.transportClose()),
          WRITE_TIMEOUT_MS,
          () => new Error('WalletConnect relay close timed out')
        ).catch(() => {});
      }
    } catch {
      // Relay failures cannot fail a local reset, including synchronous throws.
    }
  }

  private forgetLocalSessions(): void {
    this.activeSessions.clear();
    WalletConnectV1Client.getInstance().resetForWipe();
    this.emit('sessions_changed');
  }

  private purgeClient(): Promise<void> {
    if (!this.client.isInitialized()) return Promise.resolve();
    const signClient = this.client.getProvider().client;
    const core = this.client.getCore();
    const reason = getSdkError('USER_DISCONNECTED');
    const writes: Promise<unknown>[] = [
      ...signClient.session.keys.map((topic) =>
        signClient.session.delete(topic, reason)
      ),
      ...signClient.proposal.keys.map((id) =>
        signClient.proposal.delete(id, reason)
      ),
      ...signClient.pendingRequest.keys.map((id) =>
        signClient.pendingRequest.delete(id, reason)
      ),
      ...core.pairing.pairings.keys.map((topic) =>
        core.pairing.pairings.delete(topic, reason)
      ),
      ...[...core.crypto.keychain.keychain.keys()].map((tag) =>
        core.crypto.keychain.del(tag)
      ),
      ...[...core.relayer.messages.messages.keys()].map((topic) =>
        core.relayer.messages.del(topic)
      ),
      // Session-authenticate (one-click auth) stores: requests, the pairing
      // topics they arrived on, and the wallet's auth public key.
      ...signClient.auth.requests.keys.map((id) =>
        signClient.auth.requests.delete(id, reason)
      ),
      ...signClient.auth.pairingTopics.keys.map((topic) =>
        signClient.auth.pairingTopics.delete(topic, reason)
      ),
      ...signClient.auth.authKeys.keys.map((key) =>
        signClient.auth.authKeys.delete(key, reason)
      ),
    ];
    // The expirer's keys are formatted targets (`topic:<topic>`, `id:<id>`),
    // and its `del` formats its argument again: it takes the topic string or
    // the numeric id, so a target passed back as is never matches (an id
    // target becomes `topic:id:<id>`). sdkSubscriberShape.test.ts checks this.
    for (const target of core.expirer.keys) {
      let parsed: { topic?: string; id?: number };
      try {
        parsed = parseExpirerTarget(target);
      } catch {
        continue; // Left in place: the check below fails the purge.
      }
      if (parsed.topic !== undefined) core.expirer.del(parsed.topic);
      else if (parsed.id !== undefined) core.expirer.del(parsed.id);
    }
    const expiriesLeft = core.expirer.keys.length;
    for (const topic of new Set(core.history.values.map((r) => r.topic)))
      core.history.delete(topic);
    const subscriber = core.relayer.subscriber;
    subscriber.subscriptions.clear();
    subscriber.topicMap.clear();
    subscriber.pending.clear();
    // `cached` is private in @walletconnect/core: the topics held while the
    // relay is down, re-subscribed (and persisted) on the next connect. The
    // SDK empties it only after a reconnect, so an offline wipe must empty it
    // here. A plain field write; no SDK method (none that avoids the network).
    (subscriber as unknown as { cached: unknown[] }).cached = [];
    // Private in @walletconnect/sign-client's Engine. `sessionRequestQueue`
    // emits the next `session_request` only while idle and goes back to idle
    // only through the engine's own respond, delete and expiry paths, which
    // the deletes above bypass; left active, every later request would wait
    // behind the wiped one. `emittedSessionRequests` (a LimitedSet over a
    // private `set`) holds the ids already emitted. Plain field writes, no SDK
    // method; sdkSubscriberShape.test.ts fails if the fields move.
    const engine = signClient.engine as unknown as {
      sessionRequestQueue?: { state: string; queue: unknown[] };
      emittedSessionRequests?: { set?: Set<unknown> };
    };
    if (engine.sessionRequestQueue) {
      engine.sessionRequestQueue.state = 'IDLE'; // ENGINE_QUEUE_STATES.idle
      engine.sessionRequestQueue.queue = [];
    }
    engine.emittedSessionRequests?.set?.clear();
    return Promise.all(writes).then(() => {
      if (expiriesLeft > 0)
        throw new Error(
          `WalletConnect expirer kept ${expiriesLeft} entries after the purge`
        );
    });
  }

  constructor() {
    super();
    this.client = WalletConnectClient.getInstance();
    this.setupEventHandlers();
  }

  async initialize(): Promise<void> {
    // Latch and start the sweep on the FIRST entry, before anything can await:
    // this is the only moment we know the SDK's global Core has not been built
    // yet. Concurrent callers get the same promise back.
    const pendingRetentionSweep = beginRetentionSweep();

    // Prevent double initialization
    if (this.initialized) {
      console.log('WalletConnect service already initialized, skipping');
      return;
    }

    // Concurrent callers join the run already in flight instead of starting a
    // second one. The plain `initialized` flag above cannot do this on its own
    // — it is only set at the END of a successful run, so two callers that
    // arrive together would both fall through and initialize the provider
    // twice. `pair()` relies on this handle to wait out a startup race.
    if (this.initializing) return this.initializing;

    // Deferred by one microtask so the slot is reserved BEFORE any of the run
    // executes: without the sweep in front (off-native, or a warm Core) the
    // body would otherwise reach `client.initialize()` synchronously, while
    // `initializing` was still null.
    // Taken now, not when the run starts: a run that began before a wipe is
    // one the wipe's purge waits for, so it must not wait for the wipe.
    const startedDuringWipe = isWipeWindowOpen();
    this.initializing = Promise.resolve().then(() =>
      this.runInitialization(pendingRetentionSweep, startedDuringWipe)
    );
    try {
      await this.initializing;
    } finally {
      this.initializing = null;
    }
  }

  private async runInitialization(
    pendingRetentionSweep: Promise<void> | null,
    startedDuringWipe: boolean
  ): Promise<void> {
    try {
      // Must complete BEFORE the provider constructs Core: once the SDK's
      // MessageTracker is live it rewrites both message keys wholesale on the
      // next message and would clobber the swept records (PLAN-324 DR-2).
      // Never rejects — see beginRetentionSweep.
      if (pendingRetentionSweep) await pendingRetentionSweep;

      // A start during a wipe waits for it to settle: until the sweep, storage
      // still holds the previous wallet's sessions, which the SDK would
      // restore into memory.
      if (startedDuringWipe) await wipeWindowClosed();

      if (restartRequired) throw new WalletConnectRestartRequiredError();
      await this.client.initialize();
      await this.loadExistingSessions();
      await this.loadV1Sessions();

      // Set up event handlers directly after initialization
      this.setupEventHandlersDirectly();

      this.initialized = true;
      console.log('WalletConnect service initialized successfully');
    } catch (error) {
      console.error(
        'Failed to initialize WalletConnect service:',
        redactError(error)
      );
      throw error;
    }
  }

  /**
   * Drop a v1 session that cannot be restored (PLAN-260, DR-4/DR-14).
   *
   * Reached when the session key is unreadable (Android keystore desync), does
   * not match the stored topic, is malformed, or is simply absent. A v1 bridge
   * transport key is cheap to re-establish and there is nothing to recover, so
   * the session is discarded and the user re-pairs by scanning the QR again.
   */
  private async dropV1Session(
    activeStorageKey: string,
    topic: string,
    sessions: { key: string }[]
  ): Promise<void> {
    try {
      const keysToRemove = sessions.map(({ key }) => key);
      if (!keysToRemove.includes(activeStorageKey)) {
        keysToRemove.push(activeStorageKey);
      }
      if (!keysToRemove.includes(`${WC_V1_SESSION_STORAGE_KEY}:${topic}`)) {
        keysToRemove.push(`${WC_V1_SESSION_STORAGE_KEY}:${topic}`);
      }

      // dropSlot is UNCONDITIONAL here: this removes EVERY v1 row, so no
      // session survives whose key could be destroyed, and a conditional delete
      // would strand the slot whenever it was bound to a stale row.
      await deleteV1Sessions(keysToRemove, { dropSlot: true });
    } catch (error) {
      console.error(
        'Failed to drop unrestorable v1 session:',
        redactError(error)
      );
    }
  }

  private async loadV1Sessions(): Promise<void> {
    try {
      // Skip v1 session restoration in extension mode - WebSocket connections can be problematic
      // and old sessions shouldn't persist across extension reloads
      const isExtension =
        Platform.OS === 'web' && detectPlatform() === 'extension';
      if (isExtension) {
        console.log('Skipping v1 session restoration in extension mode');
        // Clean up any stale v1 sessions in extension mode
        const allKeys = await AsyncStorage.getAllKeys();
        const v1SessionKeys = allKeys.filter((key) =>
          key.startsWith(WC_V1_SESSION_STORAGE_KEY)
        );
        if (v1SessionKeys.length > 0) {
          await deleteV1Sessions(v1SessionKeys, { dropSlot: true });
          console.log('Cleared stale v1 sessions in extension mode');
        } else {
          await deleteV1Sessions([], { dropSlot: true });
        }
        return;
      }

      const v1Client = WalletConnectV1Client.getInstance();

      // Get all keys that start with v1 session prefix
      const allKeys = await AsyncStorage.getAllKeys();
      const v1SessionKeys = allKeys.filter((key) =>
        key.startsWith(WC_V1_SESSION_STORAGE_KEY)
      );

      if (v1SessionKeys.length === 0) {
        return;
      }

      const sessions = (
        await Promise.all(
          v1SessionKeys.map(async (key) => {
            const raw = await AsyncStorage.getItem(key);
            if (!raw) {
              return null;
            }

            try {
              const parsed: unknown = JSON.parse(raw);

              // Must be a non-null OBJECT. `JSON.parse('null')` and a bare
              // string/array all parse fine, then throw on the first property
              // access downstream — and that throw happens inside the filter
              // below, which would abort ALL v1 restoration over one corrupt
              // row. Treat a wrong shape exactly like unparseable: delete it.
              if (
                typeof parsed !== 'object' ||
                parsed === null ||
                Array.isArray(parsed)
              ) {
                throw new Error('v1 session entry is not an object');
              }

              // Must also carry the metadata a reconnect actually needs. A
              // shape-valid but INCOMPLETE row (say `{connected:true,
              // updatedAt:<now>}`) would otherwise win the freshest-wins
              // selection below, have no key, and take dropV1Session's
              // delete-everything path down on top of a perfectly good session.
              // Reject it here so it is deleted alone and never competes.
              const candidate = parsed as WalletConnectV1LegacyPersistedSession;
              if (!isRestorableV1Session(candidate)) {
                throw new Error('v1 session entry is missing required fields');
              }

              return { key, session: candidate };
            } catch (error) {
              // A row we cannot parse can never restore a session, but it CAN
              // still contain a valid inline key from before PLAN-260 — and
              // being skipped, it would escape both the migration and the
              // stale-row prune, leaving that key in AsyncStorage forever.
              // Delete it outright: there is nothing recoverable to lose.
              console.warn(
                'Deleting unusable v1 session entry',
                redactSensitiveForLog(key),
                redactError(error)
              );
              // Central cleanup: metadata AND queued requests. This path
              // bypasses dropV1Session entirely — and when EVERY row is
              // invalid, dropV1Session never runs at all.
              await deleteV1Session(topicFromStorageKey(key));
              return null;
            }
          })
        )
      ).filter(Boolean) as {
        key: string;
        session: WalletConnectV1LegacyPersistedSession;
      }[];

      if (sessions.length === 0) {
        return;
      }

      let candidates = sessions.filter(({ session }) => session.connected);
      if (candidates.length === 0) {
        candidates = sessions;
      }

      const sortedCandidates = candidates.sort((a, b) => {
        const aTime = a.session.updatedAt ?? 0;
        const bTime = b.session.updatedAt ?? 0;

        if (aTime === bTime) {
          return v1SessionKeys.indexOf(a.key) - v1SessionKeys.indexOf(b.key);
        }

        return bTime - aTime;
      });

      const latestEntry = sortedCandidates[0];

      if (!latestEntry) {
        return;
      }

      const { session } = latestEntry;

      // Extract topic from storage key
      const topic = latestEntry.key.replace(
        `${WC_V1_SESSION_STORAGE_KEY}:`,
        ''
      );

      // Resolve the session key for the SELECTED session only (DR-7). This is a
      // selected-session transaction, not a generic migrate-and-delete: the
      // AsyncStorage row must SURVIVE minus its key, because it carries the
      // routing metadata reconnection needs.
      let sessionKey: string | null = null;
      try {
        sessionKey = await readSessionKey(topic);
      } catch {
        // Android keystore desync (platform/mobile/secureStorage.ts): the guard
        // throws when a recorded item is present but unreadable. A bridge
        // transport key is cheap to re-establish and there is nothing to
        // recover, so drop the session and force a re-pair rather than letting
        // this escape into app startup (DR-4).
        console.error('Dropping v1 session: session key unreadable');
        await this.dropV1Session(latestEntry.key, topic, sessions);
        return;
      }

      // Two DIFFERENT questions, deliberately not conflated:
      //   hasInlineKey — is there a `key` property on the row that must be
      //     drained? True even for a malformed value: a corrupt or truncated
      //     key is still key-shaped material sitting in AsyncStorage, and
      //     leaving it there because it failed validation would be absurd.
      //   seedableKey  — is that value good enough to seed secure storage and
      //     restore the session with?
      const hasInlineKey =
        session.key !== undefined && session.key !== null && session.key !== '';
      const seedableKey = isValidV1SessionKey(session.key) ? session.key : null;

      // Whether the SECURE slot is confirmed to hold this topic's key. The
      // inline key may only be stripped when this is true — see below.
      let secureKeyConfirmed = sessionKey !== null;

      if (!sessionKey && seedableKey) {
        // Legacy row still carrying the key inline: copy it into secure storage.
        try {
          await writeSessionKey(topic, seedableKey);
          sessionKey = seedableKey;
          secureKeyConfirmed = true;
        } catch {
          // ACCEPTED RESIDUAL. Could not write secure storage at all, so the
          // inline key is the only copy and REMAINS AT REST in AsyncStorage
          // until a later boot succeeds. Deliberate: the row is intact and
          // carries a usable key, so the session is fully recoverable, and
          // dropping it would destroy a working session because secure storage
          // hiccupped. This is the pre-migration status quo, not a new leak.
          console.error('Failed to write v1 session key to secure storage');
          sessionKey = seedableKey;
        }
      }

      if (!sessionKey) {
        // No secure key and no usable legacy key: unusable (a topic mismatch, a
        // malformed envelope, or a row that was left keyless). Restore nothing
        // and surface no error — the user re-pairs.
        await this.dropV1Session(latestEntry.key, topic, sessions);
        return;
      }

      // Strip the inline key whenever the row still carries one AND the secure
      // copy is confirmed present. Both halves of that condition are load-bearing.
      //
      // Not "did we just migrate?": if a previous boot wrote the secure slot and
      // died before rewriting the row, this boot's `readSessionKey` SUCCEEDS and
      // the migration branch above is skipped — a strip conditional on migrating
      // would leave the key in AsyncStorage forever, defeating the entire point.
      //
      // But not unconditional either: if the secure write FAILED just above, the
      // inline key is the only copy left. Stripping it would leave the next boot
      // with keyless metadata and no secure key, and the session — which was
      // perfectly recoverable — would be dropped. Destroying a working session
      // to tidy up storage is the worse failure.
      //
      // Keyed on hasInlineKey, not seedableKey: a MALFORMED inline key must be
      // drained too. It cannot seed secure storage, but it is still key-shaped
      // material at rest, and skipping it because it failed validation would
      // leave it in AsyncStorage forever.
      if (hasInlineKey && secureKeyConfirmed) {
        try {
          const { key: _dropped, ...keyless } = session;
          await AsyncStorage.setItem(latestEntry.key, JSON.stringify(keyless));
        } catch {
          // ACCEPTED RESIDUAL: the key remains at rest in AsyncStorage until a
          // later boot succeeds in rewriting the row. There is no better move —
          // the secure copy is already written and the session is usable, and
          // the only way to remove the key right now would be to delete the row
          // outright, which would destroy the routing metadata and the session
          // with it. Retrying beats trading a working session for tidy storage.
          // Deliberately NOT rolled back: the prior slot may belong to a
          // different topic, so restoring it would break THIS session too.
          console.error('Failed to strip inline v1 session key from storage');
        }
      }

      // Prune the OTHER rows only after the selected session is safely
      // migrated, so a failure above cannot destroy a row we might still want.
      const staleKeys = sessions
        .map(({ key }) => key)
        .filter((key) => key !== latestEntry.key);

      if (staleKeys.length > 0) {
        // Central cleanup so the pruned rows go together with their keys. dropSlot
        // is FALSE: the selected session survives and its key must not be
        // touched — deleteV1Sessions only reaps metadata here.
        await deleteV1Sessions(staleKeys, { dropSlot: false });
      }

      // Restore never replaces a connection: a pairing link may already hold
      // the client, awaiting approval, and replacing it would turn the person's
      // answer into one for this session. Then nothing is restored; the row
      // stays and the person can re-pair.
      const connected = await v1Client.connect(
        {
          topic,
          version: '1',
          bridge: session.bridge,
          key: sessionKey,
        },
        { onlyIfIdle: true }
      );
      if (connected === false) {
        console.warn('Skipped v1 session restore: the client is in use');
        return;
      }

      // Signing requests for the restored session go through the ONE v1
      // `call_request` listener DeepLinkService owns (TASK-257). This used to
      // add its own listener that both emitted `session_request` (which the
      // app navigates on) AND navigated directly, so each request navigated
      // twice, and a later re-pair stacked a second listener on the client.
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- breaks a REAL require cycle: @/services/deeplink imports this module, so a static import here would form a load-time circular dependency.
      const DeepLinkService = require('@/services/deeplink').DeepLinkService;
      DeepLinkService.getInstance().attachV1CallRequests(v1Client, topic);
    } catch (error) {
      console.error('Failed to load v1 sessions:', redactError(error));
      // Don't throw - v1 session restoration failure shouldn't block app startup
    }
  }

  private setupEventHandlers(): void {
    // Not with the v2 handlers below: a v1 session can live without v2.
    WalletConnectV1Client.getInstance().on(
      WalletConnectV1Event.SESSION_ENDED,
      this.unlessRestartRequired(this.onV1SessionEnded.bind(this))
    );
    // These will be set up once the client is initialized
    this.on('client_ready', () => {
      this.setupEventHandlersDirectly();
    });
  }

  private setupEventHandlersDirectly(): void {
    const provider = this.client.getProvider();
    const signClient = provider.client;

    signClient.on(
      'session_proposal',
      this.unlessRestartRequired(this.onSessionProposal.bind(this))
    );
    signClient.on(
      'session_request',
      this.unlessRestartRequired(this.onSessionRequest.bind(this))
    );
    signClient.on(
      'session_update',
      this.unlessRestartRequired(this.onSessionUpdate.bind(this))
    );
    signClient.on(
      'session_delete',
      this.unlessRestartRequired(this.onSessionDelete.bind(this))
    );
    signClient.on(
      'session_expire',
      this.unlessRestartRequired(this.onSessionExpire.bind(this))
    );
  }

  /**
   * An event from a Core that lived through a wipe belongs to the wiped
   * wallet: it is dropped before the app sees it, so nothing records, answers
   * or shows it (an answer would also reconnect the relay the wipe closed).
   */
  private unlessRestartRequired<A extends unknown[]>(
    handler: (...args: A) => void
  ): (...args: A) => void {
    return (...args: A) => {
      if (restartRequired) return;
      handler(...args);
    };
  }

  async pair(uri: string): Promise<void> {
    // A pairing asked for before or during a wipe belongs to the wiped wallet:
    // if a wipe started before the SDK pairing call, it is refused rather than
    // created on the emptied client (the wait for a start can resume after the
    // wipe's purge). A Core that lived through a wipe is never started, paired
    // or approved on again. After a finished wipe is acknowledged the app
    // restarts; the next launch removes every SDK record before a Core starts,
    // including records written by an SDK pairing already in flight. Until
    // restart the old Core may still use the network on its own (see
    // purgeLocalForWipe).
    const epoch = wipeEpoch();
    try {
      // Startup race: `serviceBootstrap` starts WalletConnect and DeepLink init
      // in PARALLEL, so a cold-start `wc:` link can reach us while init is
      // still running — and now it also has the retention sweep in front of it.
      // Wait that run out rather than failing the pairing on a provider that is
      // seconds away from existing. (Only an IN-FLIGHT run is awaited: if init
      // never started, or already finished, behaviour is unchanged.)
      //
      // A FAILED run propagates rather than being swallowed: init can fail
      // after the provider exists but before the session handlers are
      // attached, and pairing onto that would complete the handshake with
      // nothing listening for the proposal — a silently lost connection.
      if (this.initializing) {
        await this.initializing;
      }
      if (wipedSince(epoch)) throw new Error('the wallet was wiped');
      if (restartRequired) throw new WalletConnectRestartRequiredError();

      const provider = this.client.getProvider();
      const signClient = provider.client;

      try {
        await signClient.pair({ uri });
      } finally {
        // A wipe that ran during the SDK call: its subscribe reopened the
        // relay the wipe closed, so close it again.
        if (restartRequired) this.closeRelayForWipe();
      }
      // The pairing belongs to the wiped wallet's Core: never report it made.
      if (restartRequired) throw new WalletConnectRestartRequiredError();
    } catch (error) {
      if (error instanceof WalletConnectRestartRequiredError) throw error;
      throw new Error(
        `Pairing failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async approveSession(
    proposal: SessionProposal,
    selectedAccounts?: AccountMetadata[]
  ): Promise<void> {
    // Checked again before each answer the SDK sends: a wipe can start while
    // the accounts and their signing authority are read.
    const epoch = wipeEpoch();
    this.refuseAfterWipe(epoch);
    try {
      const provider = this.client.getProvider();
      const signClient = provider.client;

      // Use selected accounts if provided, otherwise fall back to all signable accounts
      const accounts =
        selectedAccounts && selectedAccounts.length > 0
          ? selectedAccounts
          : await MultiAccountWalletService.getAllAccounts();

      if (accounts.length === 0) {
        throw new Error('No signable accounts available');
      }

      // Config-gated chain policy (HT-249). Read the experimental flag from the
      // store directly — this is non-React service code, so use getState().
      // Default is OFF, which gives typical users the strict per-chain policy.
      const allowUnsupportedNetworks =
        useExperimentalStore.getState().allowUnsupportedNetworks;

      // Default / strict mode (flag OFF): a proposal that REQUIRES any chain
      // this wallet does not support is rejected outright — approving it would
      // publish the wallet's addresses as signable on an unrecognized chain
      // ("ALL required supported", not "at least one"). So is one that names
      // chains of which none is supported: there is nothing to approve.
      if (isProposalUnofferable(proposal, allowUnsupportedNetworks)) {
        await this.refuseUnsupportedChains(signClient, proposal, epoch);
      }
      let chainsToInclude = getProposalChains(
        proposal,
        allowUnsupportedNetworks
      );
      const eligibility = await resolveProposalEligibility(
        accounts,
        chainsToInclude
      );
      const formattedAccounts = eligibility.flatMap(
        ({ account, eligibleChains }) =>
          eligibleChains.map((chain) =>
            formatAccountAddress(chain, account.address)
          )
      );
      const errors = eligibility.filter((result) => result.errorChains.length);
      if (errors.length)
        console.error(
          'Signing authority probe failed',
          errors.map(({ account, errorChains }) => ({
            accountId: account.id,
            chains: errorChains,
          }))
        );
      for (const chain of algorandNamespaceChains(
        proposal.requiredNamespaces
      )) {
        if (
          !eligibility.some((result) => result.eligibleChains.includes(chain))
        ) {
          throw new Error(
            `No signable accounts available for required chain ${chain}`
          );
        }
      }
      chainsToInclude = chainsToInclude.filter((chain) =>
        eligibility.some((result) => result.eligibleChains.includes(chain))
      );
      if (!formattedAccounts.length)
        throw new Error('No signable accounts available');

      // Build supported namespaces from the chains selected above (all requested
      // chains when the flag is ON, supported-only when OFF).
      const supportedNamespaces = {
        algorand: {
          chains: chainsToInclude,
          methods: advertisedMethods(proposal),
          events: DEFAULT_NAMESPACES.algorand.events,
          accounts: formattedAccounts,
        },
      };

      // Redacted (TASK-33): log chain ids + counts, not full account addresses.
      console.log('[WalletConnect] Proposal namespaces:', {
        requiredChains: algorandNamespaceChains(proposal.requiredNamespaces),
        optionalChains: algorandNamespaceChains(proposal.optionalNamespaces),
        requiredMethods:
          proposal.requiredNamespaces?.algorand?.methods?.length ?? 0,
        optionalMethods:
          proposal.optionalNamespaces?.algorand?.methods?.length ?? 0,
      });
      console.log('[WalletConnect] Our supported namespaces:', {
        chains: supportedNamespaces.algorand.chains,
        methods: supportedNamespaces.algorand.methods.length,
        accounts: supportedNamespaces.algorand.accounts.length,
      });

      // Use WalletConnect's buildApprovedNamespaces utility
      // This handles all the complex validation logic for us
      const approvedNamespaces = buildApprovedNamespaces({
        proposal: proposal as any, // Type conversion needed for SDK types
        supportedNamespaces,
      });

      console.log('[WalletConnect] Approved namespaces built:', {
        chains: approvedNamespaces.algorand?.chains ?? [],
        accounts: approvedNamespaces.algorand?.accounts?.length ?? 0,
        methods: approvedNamespaces.algorand?.methods?.length ?? 0,
      });

      // The SDK refuses to approve without a namespace that carries accounts;
      // answer the dApp as an unsupported-chain proposal instead.
      if (
        !Object.values(approvedNamespaces).some(
          (namespace) => namespace.accounts?.length > 0
        )
      ) {
        await this.refuseUnsupportedChains(signClient, proposal, epoch);
      }

      this.refuseAfterWipe(epoch);
      let session: { topic: string };
      try {
        session = await signClient.approve({
          id: proposal.id,
          namespaces: approvedNamespaces,
        });
      } finally {
        // A wipe that ran during the SDK call: the approval reopened the relay
        // the wipe closed, so close it again.
        if (restartRequired) this.closeRelayForWipe();
      }
      // A session approved on the wiped wallet's Core is never cached or
      // reported as connected.
      this.refuseAfterWipe(epoch);

      // Get the complete session data from the client after approval
      // The approve() response might not have all the data populated
      const completeSession = signClient.session.get(session.topic);

      // Store normalized session with the proposer metadata from the original proposal
      const sessionWithMetadata = {
        ...completeSession,
        peerMetadata: proposal.proposer.metadata,
      } as WalletConnectSession;

      this.sanitizeAndCacheSession(sessionWithMetadata);

      this.emit('session_approved', sessionWithMetadata);
      this.emit('sessions_changed');
    } catch (error) {
      if (
        error instanceof WalletConnectRestartRequiredError ||
        error instanceof WalletConnectUnsupportedChainError
      )
        throw error;
      console.error('Failed to approve session:', redactError(error));
      throw new Error(
        `Session approval failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Answer the dApp with a protocol-level UNSUPPORTED_CHAINS rejection, then
   * surface the failure to the caller, which shows the thrown message and
   * sends no answer of its own.
   */
  private async refuseUnsupportedChains(
    signClient: Pick<ISignClient, 'reject'>,
    proposal: SessionProposal,
    epoch: number
  ): Promise<never> {
    this.refuseAfterWipe(epoch);
    try {
      await signClient.reject({
        id: proposal.id,
        reason: getSdkError('UNSUPPORTED_CHAINS'),
      });
    } catch (rejectError) {
      console.error(
        'Failed to reject unsupported-chain proposal:',
        redactError(rejectError)
      );
    }
    this.emit('session_rejected', proposal);
    throw new WalletConnectUnsupportedChainError();
  }

  async rejectSession(proposal: SessionProposal): Promise<void> {
    this.refuseAfterWipe(wipeEpoch());
    try {
      const provider = this.client.getProvider();
      const signClient = provider.client;
      await signClient.reject({
        id: proposal.id,
        reason: getSdkError('USER_REJECTED'),
      });

      this.emit('session_rejected', proposal);
    } catch (error) {
      console.error('Failed to reject session:', redactError(error));
      throw new Error(
        `Session rejection failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async rejectProposal(
    proposalId: number,
    reason: { code: number; message: string }
  ): Promise<void> {
    this.refuseAfterWipe(wipeEpoch());
    try {
      const provider = this.client.getProvider();
      const signClient = provider.client;
      await signClient.reject({ id: proposalId, reason });
    } catch (error) {
      console.error('Failed to reject session:', redactError(error));
      throw new Error(
        `Session rejection failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async disconnectSession(topic: string): Promise<void> {
    try {
      // Check if this is a v1 session
      const v1Client = WalletConnectV1Client.getInstance();
      const v1SessionData = v1Client.getSessionData();

      if (v1SessionData && v1SessionData.handshakeTopic === topic) {
        // Disconnect v1 session
        await v1Client.disconnect();
        this.emit('session_disconnected', topic);
        this.emit('sessions_changed');
        return;
      }

      // Otherwise, disconnect v2 session
      const epoch = wipeEpoch();
      this.refuseAfterWipe(epoch);
      const signClient = this.client.getProvider().client;

      // A topic the sign client no longer holds has no peer to notify: only
      // drop it from our bookkeeping.
      if (!signClient.session.keys.includes(topic)) {
        this.activeSessions.delete(topic);
        this.emit('session_disconnected', topic);
        this.emit('sessions_changed');
        return;
      }

      // Disconnect through the sign client with the requested topic. The
      // provider's disconnect() takes no topic: it acts on the session the
      // provider picked at startup (and throws when it has none), not on this
      // one.
      try {
        await signClient.disconnect({
          topic,
          reason: getSdkError('USER_DISCONNECTED'),
        });
      } finally {
        // A wipe that ran during the SDK call: the disconnect's publish may
        // have reopened the relay the wipe closed, so close it again.
        if (restartRequired) this.closeRelayForWipe();
      }
      // The wipe already cleared our bookkeeping and announced it; nothing is
      // removed or reported for a session of the wiped wallet.
      this.refuseAfterWipe(epoch);

      this.activeSessions.delete(topic);
      this.emit('session_disconnected', topic);
      this.emit('sessions_changed');
    } catch (error) {
      if (error instanceof WalletConnectRestartRequiredError) throw error;
      console.error('Failed to disconnect session:', redactError(error));
      throw new Error(
        `Session disconnect failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  getActiveSessions(): WalletConnectSession[] {
    const v2Sessions = Array.from(this.activeSessions.values());
    const v1Sessions = this.getV1Sessions();
    return [...v2Sessions, ...v1Sessions];
  }

  private getV1Sessions(): WalletConnectSession[] {
    try {
      const v1Client = WalletConnectV1Client.getInstance();
      const v1SessionData = v1Client.getSessionData();

      if (!v1SessionData || !v1SessionData.connected) {
        return [];
      }

      // v1 peer/client metadata permits a null description, but the display
      // session type requires a string; `normalizeV1Metadata` coerces null ->
      // '' at the boundary (and returns the fallback when metadata is absent).
      // This null-safety gap was previously masked by the removed
      // `require('@/services/walletconnect/v1')` resolving to `any`.
      // Convert v1 session format to v2 session format for display
      const v1Session: WalletConnectSession = {
        topic: v1SessionData.handshakeTopic,
        peerMetadata: normalizeV1Metadata(v1SessionData.peerMeta, {
          name: 'Unknown dApp',
          description: '',
          url: '',
          icons: [],
        }),
        namespaces: {
          algorand: {
            accounts: v1SessionData.accounts.map(
              (addr: string) => `algorand:${v1SessionData.chainId}:${addr}`
            ),
            methods: ['algo_signTxn'],
            events: [],
            chains: [`algorand:${v1SessionData.chainId}`],
          },
        },
        expiry: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60, // 7 days from now
        acknowledged: true,
        controller: v1SessionData.clientId,
        self: {
          publicKey: v1SessionData.clientId,
          metadata: normalizeV1Metadata(v1SessionData.clientMeta, {
            name: 'Voi Wallet',
            description: 'Mobile wallet for Voi Network',
            url: 'https://getvoi.app',
            icons: [
              'https://getvoi.app/android-chrome-192x192.png',
              'https://getvoi.app/android-chrome-512x512.png',
            ],
          }),
        },
        peer: {
          publicKey: v1SessionData.peerId,
          metadata: normalizeV1Metadata(v1SessionData.peerMeta, {
            name: 'Unknown dApp',
            description: '',
            url: '',
            icons: [],
          }),
        },
      };

      return [v1Session];
    } catch (error) {
      console.error('Failed to get v1 sessions:', redactError(error));
      return [];
    }
  }

  getSession(topic: string): WalletConnectSession | undefined {
    return this.activeSessions.get(topic);
  }

  /**
   * DR-5 / DR-14 — the CAIP-10 accounts a LIVE session approved for one
   * specific chain, used to bind signing to the session that asked.
   *
   * Authorization is chain-scoped, not topic-wide: a session can approve
   * address A on Voi but not on Algorand, so the full
   * `algorand:<chain>:<address>` strings are returned and callers must compare
   * whole strings rather than reducing to a bare address set.
   *
   * Returns an EMPTY array when the session is absent, expired, disconnected,
   * topic-mismatched, or simply approved nothing on `chainId`. Callers must
   * treat empty as a rejection — the wallet's local accounts are never
   * substituted for the session's.
   */
  getApprovedAccountsForChain(topic: string, chainId: string): string[] {
    if (!topic || !chainId) {
      return [];
    }

    try {
      // v1 first: it keeps a single session whose accounts were retained at
      // approval time. Its numeric chain id must resolve to the SAME CAIP-2
      // chain the caller is asking about (DR-11), otherwise it authorizes
      // nothing here.
      const v1SessionData =
        WalletConnectV1Client.getInstance().getSessionData();
      if (
        v1SessionData &&
        v1SessionData.connected &&
        v1SessionData.handshakeTopic === topic
      ) {
        const resolved = resolveV1Chain(v1SessionData.chainId);
        if (!resolved || resolved.chainId !== chainId) {
          return [];
        }
        return v1SessionData.accounts.map((address) =>
          formatAccountAddress(chainId, address)
        );
      }

      const session = this.activeSessions.get(topic);
      if (!session || isSessionExpired(session)) {
        return [];
      }

      const accounts = session.namespaces?.algorand?.accounts ?? [];
      return accounts.filter((caipAccount) => {
        const parsed = parseAccountAddress(caipAccount);
        return parsed?.chainId === chainId;
      });
    } catch (error) {
      console.error(
        'Failed to resolve session-approved accounts:',
        redactError(error)
      );
      return [];
    }
  }

  async respondToRequest(
    topic: string,
    id: number,
    result: any
  ): Promise<void> {
    // Refused once a wipe has started; a respond the SDK is already sending
    // when it starts is not stopped (see purgeLocalForWipe).
    this.refuseAfterWipe(wipeEpoch());
    try {
      const provider = this.client.getProvider();
      const signClient = provider.client;

      await signClient.respond({
        topic,
        response: {
          id,
          jsonrpc: '2.0',
          result,
        },
      });
    } catch (error) {
      console.error('Failed to respond to request:', redactError(error));
      throw new Error(
        `Request response failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  async rejectRequest(topic: string, id: number, error: any): Promise<void> {
    this.refuseAfterWipe(wipeEpoch());
    try {
      const provider = this.client.getProvider();
      const signClient = provider.client;

      await signClient.respond({
        topic,
        response: {
          id,
          jsonrpc: '2.0',
          error: {
            code: error.code || 5001,
            message: error.message || 'User rejected the request',
          },
        },
      });
    } catch (err) {
      console.error('Failed to reject request:', redactError(err));
      throw new Error(
        `Request rejection failed: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    }
  }

  private async loadExistingSessions(): Promise<void> {
    try {
      const provider = this.client.getProvider();
      const signClient = provider.client;

      // Use the client's session manager to get all sessions
      const sessions = signClient.session.getAll();

      for (const session of sessions) {
        if (!isSessionExpired(session as unknown as WalletConnectSession)) {
          this.sanitizeAndCacheSession(
            session as unknown as WalletConnectSession
          );
        } else {
          // Clean up expired session
          await this.disconnectSession(session.topic).catch(() => {
            // Ignore errors when cleaning up expired sessions
          });
        }
      }
    } catch (error) {
      console.error('Failed to load existing sessions:', redactError(error));
    }
  }

  private onSessionProposal(
    event: SignClientTypes.EventArguments['session_proposal']
  ): void {
    // Verify's result is display-only and never logged.
    const verify = readVerifyContext(event.verifyContext);
    const proposal: SessionProposal = {
      id: event.id,
      pairingTopic: event.params.pairingTopic,
      proposer: {
        publicKey: event.params.proposer.publicKey,
        metadata: sanitizeMetadata(event.params.proposer.metadata),
      },
      requiredNamespaces: event.params.requiredNamespaces,
      optionalNamespaces: event.params.optionalNamespaces,
      sessionProperties: event.params.sessionProperties,
      expiryTimestamp: event.params.expiryTimestamp,
      ...(verify ? { verify } : {}),
    };

    this.emit('session_proposal', proposal);
  }

  private onSessionRequest(
    event: SignClientTypes.EventArguments['session_request']
  ): void {
    // Each request carries its own Verify result, read afresh.
    const verify = readVerifyContext(event.verifyContext);
    const requestEvent: WalletConnectRequestEvent = {
      id: event.id,
      topic: event.topic,
      params: {
        request: event.params.request,
        chainId: event.params.chainId,
      },
      ...(verify ? { verify } : {}),
    };

    this.emit('session_request', requestEvent);
  }

  private onSessionDelete(
    event: SignClientTypes.EventArguments['session_delete']
  ): void {
    this.activeSessions.delete(event.topic);
    this.emit('session_deleted', event);
    this.emit('sessions_changed');
  }

  /** The dApp ended its v1 session, which the v1 client no longer holds. */
  private onV1SessionEnded(event: { topic: string }): void {
    this.emit('session_deleted', event);
    this.emit('sessions_changed');
  }

  private onSessionExpire(
    event: SignClientTypes.EventArguments['session_expire']
  ): void {
    this.activeSessions.delete(event.topic);
    this.emit('session_expired', event);
    this.emit('sessions_changed');
  }

  private onSessionUpdate(
    event: SignClientTypes.EventArguments['session_update']
  ): void {
    try {
      const provider = this.client.getProvider();
      const signClient = provider.client;
      const updated = signClient.session.get(event.topic);
      if (updated) {
        this.sanitizeAndCacheSession(
          updated as unknown as WalletConnectSession
        );
        this.emit('session_updated', updated);
        this.emit('sessions_changed');
      }
    } catch (e) {
      console.warn('Failed to handle session_update:', redactError(e));
    }
  }

  private sanitizeAndCacheSession(session: WalletConnectSession): void {
    // Try multiple ways to get peer metadata, prioritizing already set peerMetadata
    const peer =
      session.peerMetadata ||
      (session as any).peer?.metadata ||
      (session as any).peerMetadata ||
      {};

    const normalized = {
      ...session,
      peerMetadata: sanitizeMetadata(peer),
    } as WalletConnectSession;
    this.activeSessions.set(session.topic, normalized);
  }
}

export * from './types';
export * from './config';
export * from './utils';
