/**
 * TASK-159 — P0 tests for remoteSignerStore (zustand).
 *
 * Three concerns, per acceptance criteria:
 *   1. Persistence — assert NO sensitive material is written to AsyncStorage
 *      (the air-gapped signer's pending request / transaction bytes stay in
 *      memory only), and that only the four whitelisted keys are ever persisted.
 *   2. Replay / duplicate-request prevention — a processed request id is
 *      rejected by `validateRequest`, and that rejection survives a restart
 *      (persisted `processedRequestIds` are re-hydrated by `initialize`).
 *   3. Request state-machine transitions — the `SigningProgress` progression
 *      idle → reviewing → signing → complete (and the error branch), plus the
 *      reset back to idle / request replacement.
 *
 * DR-3 / CLAUDE.md: this is TEST-ONLY — the store/crypto source is never
 * modified. All key material used as leak canaries is REAL algosdk-derived
 * crypto from the shared fixtures (no fabricated bytes). Real secrets are
 * deliberately routed THROUGH the store's in-memory state — as a mnemonic
 * string, as the raw 64-byte secret key, and as a base64 transaction blob — so
 * the "not persisted / not logged" assertions check EVERY serialized encoding
 * (hex, base64, JSON array, JSON object) and would genuinely FAIL if the store
 * ever wrote or logged that state. They are not vacuous.
 *
 * The AsyncStorage mock commits writes only after a microtask (mirroring the
 * real async native module), so every assertion that depends on a durable value
 * must await a flush — that makes the store's fire-and-forget persistence of
 * processed-request ids explicit rather than hidden behind a synchronous mock.
 */

import algosdk from 'algosdk';
import { Buffer } from 'buffer';

import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import {
  REMOTE_SIGNER_CONSTANTS,
  RemoteSignerRequest,
  SignerDeviceInfo,
} from '@/types/remoteSigner';
import { runWipeResets } from '@/services/wipe/gate';

// getCrypto().randomUUID() backs generateDeviceId (initializeSignerConfig).
// Route it through Node's CSPRNG so the store runs under jest without the
// native/expo platform adapter — real random ids, no fabricated bytes.
jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  return {
    getCrypto: () => ({
      randomUUID: (): string => nodeCrypto.randomUUID(),
    }),
  };
});

// In-memory AsyncStorage. The backing map (mock-prefixed so the jest.mock
// factory may close over it) persists across the module's own reads/writes so
// initialize() can re-hydrate what the actions wrote; tests clear it via
// mockAsyncStore in beforeEach. setItem commits only after a microtask so the
// store's non-awaited (fire-and-forget) persistence surfaces in tests.
const mockAsyncStore = new Map<string, string>();
// How many more reads of a key reject.
const mockReadFailures = new Map<string, number>();
// Reads wait for this promise, when one is set.
let mockReadGate: Promise<void> | null = null;
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (key: string) => {
      const value = mockAsyncStore.has(key) ? mockAsyncStore.get(key)! : null;
      const failures = mockReadFailures.get(key) ?? 0;
      if (mockReadGate) await mockReadGate;
      if (failures > 0) {
        mockReadFailures.set(key, failures - 1);
        throw new Error('read failed');
      }
      return value;
    }),
    setItem: jest.fn(async (key: string, value: string) => {
      await Promise.resolve();
      mockAsyncStore.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      await Promise.resolve();
      mockAsyncStore.delete(key);
    }),
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  useRemoteSignerStore,
  __drainProcessedPersistChainForTests,
} from '../remoteSignerStore';

// Storage keys — mirror the (unexported) STORAGE_KEYS in the source. If the
// source keys ever drift, the persisted-keys whitelist test below catches it.
const STORAGE_KEYS = {
  APP_MODE: '@voi_remote_signer_mode',
  SIGNER_CONFIG: '@voi_signer_config',
  PAIRED_SIGNERS: '@voi_paired_signers',
  PROCESSED_REQUESTS: '@voi_processed_requests',
} as const;
const ALLOWED_KEYS = new Set<string>(Object.values(STORAGE_KEYS));

const setItemMock = AsyncStorage.setItem as jest.Mock;

/** Drain microtasks + the 0ms macrotask queue so deferred writes commit. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Every value written to AsyncStorage this test, concatenated. */
function allPersistedValues(): string {
  return setItemMock.mock.calls.map((call) => String(call[1])).join('\n');
}

/** Distinct keys written to AsyncStorage this test. */
function persistedKeys(): string[] {
  return setItemMock.mock.calls.map((call) => String(call[0]));
}

/** Flatten an Error to a scannable string (JSON.stringify(Error) === "{}"). */
function errorToString(err: Error): string {
  return `${err.name}: ${err.message}\n${err.stack ?? ''}`;
}

/**
 * Serialize a console argument so an object/typed-array/Error carrying a secret
 * is surfaced (a naive `String(obj)` collapses to "[object Object]" and
 * `JSON.stringify(new Error(secret))` collapses to "{}", both hiding a leak).
 * Uint8Arrays become plain number arrays so byte-form leaks are seen; Errors
 * expose message + stack.
 */
function serializeArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return errorToString(arg);
  try {
    return JSON.stringify(arg, (_key, value) => {
      if (value instanceof Uint8Array) return Array.from(value);
      if (value instanceof Error) return errorToString(value);
      return value;
    });
  } catch {
    return String(arg);
  }
}

/** All console output captured this test, fully serialized across EVERY channel. */
function allConsoleOutput(): string {
  return consoleSpies
    .flatMap((spy) => spy.mock.calls)
    .map((call) => call.map(serializeArg).join(' '))
    .join('\n');
}

/**
 * Every plausible serialized encoding of a byte array. If any of these
 * substrings appears in persisted state or logs, those bytes leaked. Covers
 * the four ways a byte buffer typically ends up in a string: hex, base64,
 * `JSON.stringify(Array.from(bytes))` ("[..]") and `JSON.stringify(bytes)`
 * ("{\"0\":..}", how a raw Uint8Array serializes).
 */
function byteEncodings(bytes: Uint8Array): string[] {
  const buf = Buffer.from(bytes);
  return [
    buf.toString('hex'),
    buf.toString('base64'),
    JSON.stringify(Array.from(bytes)),
    JSON.stringify(bytes),
  ];
}

/** Base64 msgpack of a real (harmless self-payment) unsigned transaction. */
function txnBlob(sender: string): string {
  return Buffer.from(
    algosdk.encodeUnsignedTransaction(paymentTxn(sender))
  ).toString('base64');
}

/** A well-formed, currently-valid signing request with `count` real txns. */
function makeRequest(
  overrides: Partial<RemoteSignerRequest> = {},
  count = 1
): RemoteSignerRequest {
  const acct = makeAccount('signer-primary');
  const txns = Array.from({ length: count }, (_, i) => ({
    i,
    b: txnBlob(acct.addr),
    s: acct.addr,
  }));
  return {
    v: REMOTE_SIGNER_CONSTANTS.PROTOCOL_VERSION,
    t: 'req',
    id: 'req-00000000-0000-4000-8000-000000000001',
    ts: Date.now(),
    net: 'voi',
    gh: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    txns,
    ...overrides,
  };
}

const INITIAL_PROGRESS = {
  currentIndex: 0,
  totalTransactions: 0,
  status: 'idle' as const,
};

/**
 * Every function-valued property of `console` (own + inherited), so the no-leak
 * assertion captures EVERY output channel — log/info/warn/error, but also
 * trace/dir/table/group*, and the argument-taking utilities count/assert/
 * timeLog/timeEnd/timeStamp. Enumerating dynamically (rather than a hand-picked
 * list) means a regression can't leak a secret via some rarely-used method the
 * harness forgot to spy.
 */
function allConsoleMethodNames(): string[] {
  const names = new Set<string>();
  let obj: object | null = console;
  while (obj && obj !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(obj)) {
      if (
        typeof (console as unknown as Record<string, unknown>)[name] ===
        'function'
      ) {
        names.add(name);
      }
    }
    obj = Object.getPrototypeOf(obj);
  }
  return [...names];
}

let consoleSpies: jest.SpyInstance[];

describe('remoteSignerStore (TASK-159)', () => {
  beforeEach(async () => {
    // Drain + reset the module-level persistence chain FIRST so any queued write
    // from a prior test runs to completion (against the about-to-be-cleared
    // store), then wipe storage — this guarantees no cross-test write bleed.
    await __drainProcessedPersistChainForTests();
    mockAsyncStore.clear();
    // Silence + capture the store's chatty logging across every channel (also
    // lets us assert no secret is ever logged, on any method).
    consoleSpies = [];
    for (const name of allConsoleMethodNames()) {
      try {
        consoleSpies.push(
          jest
            .spyOn(console, name as jest.FunctionPropertyNames<Console>)
            .mockImplementation(() => {})
        );
      } catch {
        // Non-configurable property — cannot spy; skip it.
      }
    }
    // Reset the singleton store to a pristine slate (fresh Set/Map instances).
    useRemoteSignerStore.setState({
      appMode: 'wallet',
      isInitialized: false,
      signerConfig: null,
      pendingRequest: null,
      signingProgress: { ...INITIAL_PROGRESS },
      processedRequestIds: new Set<string>(),
      pairedSigners: new Map<string, SignerDeviceInfo>(),
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // 1. Persistence — no sensitive material at rest
  // -------------------------------------------------------------------------
  describe('persistence', () => {
    it('never persists or logs the pending request, its txn bytes, or key material', async () => {
      const canary = makeAccount('leak-canary');
      const acct = makeAccount('signer-primary');
      const rawTxn = algosdk.encodeUnsignedTransaction(paymentTxn(acct.addr));
      const blob = Buffer.from(rawTxn).toString('base64');
      // The private half of the 64-byte sk is its first 32 bytes (seed); a
      // regression could leak just that.
      const seed = canary.sk.slice(0, 32);

      // Route REAL secrets through in-memory state in three forms: a 25-word
      // mnemonic (meta.desc), the raw 64-byte secret key (attached to the
      // request object), and a base64 transaction blob (txns[].b).
      const request = makeRequest({
        txns: [{ i: 0, b: blob, s: acct.addr }],
        meta: { desc: canary.mnemonic },
      }) as RemoteSignerRequest & { skCanary?: Uint8Array };
      request.skCanary = canary.sk;

      const store = useRemoteSignerStore.getState();
      store.setPendingRequest(request);

      // setPendingRequest is in-memory only — it writes nothing at all.
      expect(setItemMock).not.toHaveBeenCalled();
      expect(useRemoteSignerStore.getState().pendingRequest).toBe(request);

      // Drive EVERY persisting action while the secret-bearing request is set,
      // so a regression that serialized store state (incl. pendingRequest) to
      // disk during any of these would be caught.
      await store.setAppMode('signer');
      await store.initializeSignerConfig('Air-gapped Pixel');
      await store.updateSignerDeviceName('Renamed Signer');
      await store.addPairedSigner({
        deviceId: 'voi-signer-abc',
        pairedAt: Date.now(),
        addresses: [makeAccount('paired').addr],
      });
      await store.updateSignerActivity('voi-signer-abc');
      await store.removePairedSigner('voi-signer-abc');
      store.markRequestProcessed(request.id);
      await flush();

      // Check the mnemonic plus every byte encoding of the full secret key, the
      // 32-byte seed, and the decoded transaction bytes — so a leak of any of
      // them (hex/base64/JSON array/JSON object, or a decode-then-persist of the
      // blob) is caught, not just the original base64 blob string.
      const canaries = [
        canary.mnemonic,
        blob,
        ...byteEncodings(canary.sk),
        ...byteEncodings(seed),
        ...byteEncodings(rawTxn),
      ];

      const persisted = allPersistedValues();
      expect(setItemMock).toHaveBeenCalled(); // guard: writes DID happen…
      for (const secret of canaries) {
        expect(persisted).not.toContain(secret); // …none carried a secret.
      }

      const logs = allConsoleOutput();
      for (const secret of canaries) {
        expect(logs).not.toContain(secret);
      }
    });

    it('only ever writes the four whitelisted storage keys', async () => {
      const store = useRemoteSignerStore.getState();

      await store.setAppMode('signer');
      await store.initializeSignerConfig('Air-gapped Pixel');
      // In-memory-only actions must not add any storage writes.
      store.setPendingRequest(makeRequest());
      store.setSigningProgress({ status: 'signing' });
      await store.addPairedSigner({
        deviceId: 'voi-signer-abc',
        pairedAt: Date.now(),
        addresses: [makeAccount('paired').addr],
      });
      store.markRequestProcessed('req-x');
      await flush();

      const keys = persistedKeys();
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) {
        expect(ALLOWED_KEYS.has(key)).toBe(true);
      }
      // The four persisting actions each wrote their own key.
      expect(new Set(keys)).toEqual(
        new Set([
          STORAGE_KEYS.APP_MODE,
          STORAGE_KEYS.SIGNER_CONFIG,
          STORAGE_KEYS.PAIRED_SIGNERS,
          STORAGE_KEYS.PROCESSED_REQUESTS,
        ])
      );
    });

    it('persisted signer config contains only public device metadata', async () => {
      await useRemoteSignerStore
        .getState()
        .initializeSignerConfig('Air-gapped Pixel');

      const raw = mockAsyncStore.get(STORAGE_KEYS.SIGNER_CONFIG);
      expect(raw).toBeTruthy();
      const config = JSON.parse(raw!);
      // Exactly the public config shape — no key/seed/mnemonic fields.
      expect(new Set(Object.keys(config))).toEqual(
        new Set(['deviceId', 'deviceName', 'requirePinPerTxn'])
      );
      expect(config.deviceId).toMatch(/^voi-signer-/);
      expect(config.deviceName).toBe('Air-gapped Pixel');
    });

    it('re-hydrates paired signers and processed ids across a restart', async () => {
      const store = useRemoteSignerStore.getState();
      const pairedAddr = makeAccount('paired').addr;
      await store.addPairedSigner({
        deviceId: 'voi-signer-xyz',
        deviceName: 'Old Phone',
        pairedAt: 1000,
        addresses: [pairedAddr],
      });
      store.markRequestProcessed('req-persisted-1');
      await flush(); // let the fire-and-forget processed-ids write land

      // Simulate a fresh app launch: wipe in-memory state, keep AsyncStorage.
      useRemoteSignerStore.setState({
        pairedSigners: new Map(),
        processedRequestIds: new Set(),
        isInitialized: false,
      });

      await useRemoteSignerStore.getState().initialize();

      const rehydrated = useRemoteSignerStore.getState();
      expect(rehydrated.isInitialized).toBe(true);
      expect(rehydrated.pairedSigners.get('voi-signer-xyz')).toEqual({
        deviceId: 'voi-signer-xyz',
        deviceName: 'Old Phone',
        pairedAt: 1000,
        addresses: [pairedAddr],
      });
      expect(rehydrated.processedRequestIds.has('req-persisted-1')).toBe(true);
    });

    it('initialize() on empty storage yields safe wallet-mode defaults', async () => {
      await useRemoteSignerStore.getState().initialize();
      const state = useRemoteSignerStore.getState();
      expect(state.appMode).toBe('wallet');
      expect(state.signerConfig).toBeNull();
      expect(state.pairedSigners.size).toBe(0);
      expect(state.processedRequestIds.size).toBe(0);
      expect(state.isInitialized).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 2. Replay / duplicate-request prevention
  // -------------------------------------------------------------------------
  describe('replay prevention', () => {
    it('accepts a fresh request but rejects the same id on replay', () => {
      const store = useRemoteSignerStore.getState();
      const request = makeRequest();

      // First presentation: valid.
      expect(store.validateRequest(request)).toEqual({ valid: true });
      expect(store.isRequestProcessed(request.id)).toBe(false);

      // Signer processes it.
      store.markRequestProcessed(request.id);
      expect(
        useRemoteSignerStore.getState().isRequestProcessed(request.id)
      ).toBe(true);

      // Replay of the identical request id is now rejected as a duplicate,
      // even though every other field is still valid (fresh timestamp etc.).
      const replay = makeRequest({ ts: Date.now() });
      expect(useRemoteSignerStore.getState().validateRequest(replay)).toEqual({
        valid: false,
        error: 'Request has already been processed',
      });
    });

    it('updates the in-memory replay guard synchronously; persistence is fire-and-forget', async () => {
      const store = useRemoteSignerStore.getState();
      store.markRequestProcessed('req-fire');

      // In-session replay protection is effective immediately…
      expect(
        useRemoteSignerStore.getState().processedRequestIds.has('req-fire')
      ).toBe(true);
      // …while the durable write is fire-and-forget: nothing on disk yet.
      expect(
        mockAsyncStore.get(STORAGE_KEYS.PROCESSED_REQUESTS)
      ).toBeUndefined();

      await flush();
      expect(mockAsyncStore.get(STORAGE_KEYS.PROCESSED_REQUESTS)).toBe(
        JSON.stringify(['req-fire'])
      );
    });

    it('keeps the in-memory replay guard even when the durable write fails', async () => {
      // Model a rejected native write (e.g. disk full) for the processed-ids
      // persistence. markRequestProcessed must not throw and must still block
      // replays within the session.
      setItemMock.mockImplementationOnce(async () => {
        throw new Error('disk full');
      });

      const store = useRemoteSignerStore.getState();
      expect(() => store.markRequestProcessed('req-nowrite')).not.toThrow();
      await flush();

      const state = useRemoteSignerStore.getState();
      expect(state.processedRequestIds.has('req-nowrite')).toBe(true);
      expect(state.validateRequest(makeRequest({ id: 'req-nowrite' }))).toEqual(
        {
          valid: false,
          error: 'Request has already been processed',
        }
      );
    });

    // FIXED (TASK-166 BUG1): a TRANSIENT durable-write failure no longer drops
    // the replay guard. The serialized persistence chain retries the write, so a
    // first-attempt failure (disk full) is recovered, the id lands on disk, and
    // a restart re-hydrates it — the replay stays blocked cross-restart.
    // (A PERMANENT/retry-exhausted failure is the accepted residual of the
    // sync/void contract; closing that fully would require awaiting the write
    // before releasing the signature.)
    it('re-blocks replay after restart when the first durable write attempt failed (retried)', async () => {
      // Fail ONLY the first setItem for the processed-ids write; the retry wins.
      setItemMock.mockImplementationOnce(async () => {
        throw new Error('disk full');
      });

      const store = useRemoteSignerStore.getState();
      store.markRequestProcessed('req-lost');
      await flush();

      // The retry persisted the id despite the first failure.
      expect(mockAsyncStore.get(STORAGE_KEYS.PROCESSED_REQUESTS)).toBe(
        JSON.stringify(['req-lost'])
      );

      // Restart: only AsyncStorage survives, the in-memory Set is gone.
      useRemoteSignerStore.setState({
        processedRequestIds: new Set(),
        isInitialized: false,
      });
      await useRemoteSignerStore.getState().initialize();

      // Replay still rejected after restart.
      expect(
        useRemoteSignerStore
          .getState()
          .validateRequest(makeRequest({ id: 'req-lost' }))
      ).toEqual({
        valid: false,
        error: 'Request has already been processed',
      });
    });

    // Durability integration check: two rapid marks both persist and survive a
    // restart. (This passes on the old code too under a FIFO write mock — the
    // out-of-order race is guarded non-vacuously by the delayed-write test
    // below, which fails against the pre-fix source.)
    it('persists both ids from rapid marks and blocks each replay after restart', async () => {
      const store = useRemoteSignerStore.getState();
      store.markRequestProcessed('req-a');
      store.markRequestProcessed('req-b');
      await flush();

      // Disk holds BOTH ids (serialized, latest-set-at-write-time writes).
      const persisted = new Set<string>(
        JSON.parse(mockAsyncStore.get(STORAGE_KEYS.PROCESSED_REQUESTS)!)
      );
      expect(persisted.has('req-a')).toBe(true);
      expect(persisted.has('req-b')).toBe(true);

      // Restart from disk only — both replays stay blocked.
      useRemoteSignerStore.setState({
        processedRequestIds: new Set(),
        isInitialized: false,
      });
      await useRemoteSignerStore.getState().initialize();

      const state = useRemoteSignerStore.getState();
      expect(state.validateRequest(makeRequest({ id: 'req-a' }))).toEqual({
        valid: false,
        error: 'Request has already been processed',
      });
      expect(state.validateRequest(makeRequest({ id: 'req-b' }))).toEqual({
        valid: false,
        error: 'Request has already been processed',
      });
    });

    // A delayed write still persists EVERY id, because each queued task reads
    // the latest set at execution time (belt-and-suspenders on ordering): defer
    // the first write, mark two ids, then release — the single write captures
    // both. Proves the latest-set-at-write-time property directly.
    it('a delayed processed-id write persists every id marked before it runs', async () => {
      let releaseFirstWrite!: () => void;
      setItemMock.mockImplementationOnce(
        (key: string, value: string) =>
          new Promise<void>((resolve) => {
            releaseFirstWrite = () => {
              mockAsyncStore.set(key, value);
              resolve();
            };
          })
      );

      const store = useRemoteSignerStore.getState();
      store.markRequestProcessed('req-a'); // enqueues the (deferred) first write
      store.markRequestProcessed('req-b'); // marked before the write executes
      await flush(); // let the first (deferred) write reach setItem and park

      releaseFirstWrite();
      await flush();

      const persisted = new Set<string>(
        JSON.parse(mockAsyncStore.get(STORAGE_KEYS.PROCESSED_REQUESTS)!)
      );
      expect(persisted.has('req-a')).toBe(true);
      expect(persisted.has('req-b')).toBe(true);
    });

    // FIXED (TASK-166, Codex diff-review P1): a markRequestProcessed that lands
    // WHILE initialize() is hydrating from disk must not lose durability. Its
    // queued write can persist a partial set and clobber the loaded ids on disk;
    // initialize() re-persists the merged union so the durable copy matches
    // memory and a later restart still blocks both.
    it('re-persists the merged union so a mark during hydration survives restart', async () => {
      // Disk already holds an old processed id from a prior session.
      mockAsyncStore.set(
        STORAGE_KEYS.PROCESSED_REQUESTS,
        JSON.stringify(['old-id'])
      );
      // Fresh process: in-memory guard empty, not yet initialized.
      useRemoteSignerStore.setState({
        processedRequestIds: new Set(),
        isInitialized: false,
      });

      // Defer the mark's persist write so it lands AFTER initialize() has read
      // the old id — modelling the clobber: the mark's partial write (['new-id'])
      // would otherwise overwrite ['old-id'] on disk.
      let releaseMarkWrite!: () => void;
      setItemMock.mockImplementationOnce(
        (key: string, value: string) =>
          new Promise<void>((resolve) => {
            releaseMarkWrite = () => {
              mockAsyncStore.set(key, value);
              resolve();
            };
          })
      );

      // Start hydration and, while it is in flight, mark a new id.
      const initP = useRemoteSignerStore.getState().initialize();
      useRemoteSignerStore.getState().markRequestProcessed('new-id');

      await initP; // union merges {new-id} with loaded {old-id}; re-persist queued
      releaseMarkWrite(); // the mark's clobber write lands (['new-id'])
      await flush(); // then the re-persist writes the full union

      // Durable copy has BOTH ids despite the clobber.
      const persisted = new Set<string>(
        JSON.parse(mockAsyncStore.get(STORAGE_KEYS.PROCESSED_REQUESTS)!)
      );
      expect(persisted.has('old-id')).toBe(true);
      expect(persisted.has('new-id')).toBe(true);

      // Restart from disk only — both replays stay blocked.
      useRemoteSignerStore.setState({
        processedRequestIds: new Set(),
        isInitialized: false,
      });
      await useRemoteSignerStore.getState().initialize();
      const state = useRemoteSignerStore.getState();
      expect(state.validateRequest(makeRequest({ id: 'old-id' }))).toEqual({
        valid: false,
        error: 'Request has already been processed',
      });
      expect(state.validateRequest(makeRequest({ id: 'new-id' }))).toEqual({
        valid: false,
        error: 'Request has already been processed',
      });
    });

    it('persists processed ids so replays are blocked after a restart', async () => {
      const store = useRemoteSignerStore.getState();
      store.markRequestProcessed('req-replayable');
      await flush();

      expect(mockAsyncStore.get(STORAGE_KEYS.PROCESSED_REQUESTS)).toBe(
        JSON.stringify(['req-replayable'])
      );

      // Fresh launch: only AsyncStorage survives.
      useRemoteSignerStore.setState({
        processedRequestIds: new Set(),
        isInitialized: false,
      });
      await useRemoteSignerStore.getState().initialize();

      const replay = makeRequest({ id: 'req-replayable' });
      expect(useRemoteSignerStore.getState().validateRequest(replay)).toEqual({
        valid: false,
        error: 'Request has already been processed',
      });
    });

    it('marking the same id twice is idempotent (no duplicate set entries)', () => {
      const store = useRemoteSignerStore.getState();
      store.markRequestProcessed('req-dup');
      store.markRequestProcessed('req-dup');
      expect(useRemoteSignerStore.getState().processedRequestIds.size).toBe(1);
    });

    it('markRequestProcessed accumulates ids without dropping earlier ones', async () => {
      const store = useRemoteSignerStore.getState();
      store.markRequestProcessed('req-a');
      store.markRequestProcessed('req-b');
      await flush();

      const ids = useRemoteSignerStore.getState().processedRequestIds;
      expect(ids.has('req-a')).toBe(true);
      expect(ids.has('req-b')).toBe(true);
      expect(mockAsyncStore.get(STORAGE_KEYS.PROCESSED_REQUESTS)).toBe(
        JSON.stringify(['req-a', 'req-b'])
      );
    });

    it('rejects expired, future, wrong-version, wrong-type, and empty requests', () => {
      const store = useRemoteSignerStore.getState();

      // Expired (older than the 5-minute window).
      expect(
        store.validateRequest(
          makeRequest({
            ts: Date.now() - REMOTE_SIGNER_CONSTANTS.MAX_REQUEST_AGE_MS - 1000,
          })
        )
      ).toEqual({
        valid: false,
        error: 'Request has expired (older than 5 minutes)',
      });

      // Future timestamp beyond the 30s clock-skew allowance.
      expect(
        store.validateRequest(makeRequest({ ts: Date.now() + 60_000 }))
      ).toEqual({
        valid: false,
        error: 'Request timestamp is in the future',
      });

      // Unsupported protocol version.
      expect(
        store.validateRequest(
          makeRequest({ v: 2 as unknown as RemoteSignerRequest['v'] })
        )
      ).toEqual({ valid: false, error: 'Unsupported protocol version: 2' });

      // Wrong payload type.
      expect(
        store.validateRequest(
          makeRequest({ t: 'res' as unknown as RemoteSignerRequest['t'] })
        )
      ).toEqual({
        valid: false,
        error: 'Invalid payload type - expected signing request',
      });

      // No transactions.
      expect(store.validateRequest(makeRequest({ txns: [] }))).toEqual({
        valid: false,
        error: 'No transactions in request',
      });
    });

    it('allows a request timestamp within the 30s future clock-skew window', () => {
      const store = useRemoteSignerStore.getState();
      expect(
        store.validateRequest(makeRequest({ ts: Date.now() + 10_000 }))
      ).toEqual({ valid: true });
    });
  });

  // -------------------------------------------------------------------------
  // 3. Request state-machine transitions (SigningProgress)
  // -------------------------------------------------------------------------
  describe('request state transitions', () => {
    it('starts idle with no pending request', () => {
      const state = useRemoteSignerStore.getState();
      expect(state.pendingRequest).toBeNull();
      expect(state.signingProgress).toEqual(INITIAL_PROGRESS);
    });

    it('enters reviewing with the correct txn count on setPendingRequest', () => {
      const request = makeRequest({}, 3);
      useRemoteSignerStore.getState().setPendingRequest(request);

      const state = useRemoteSignerStore.getState();
      expect(state.pendingRequest).toBe(request);
      expect(state.signingProgress).toEqual({
        currentIndex: 0,
        totalTransactions: 3,
        status: 'reviewing',
      });
    });

    it('progresses reviewing → signing → complete, preserving the txn total', () => {
      const store = useRemoteSignerStore.getState();
      store.setPendingRequest(makeRequest({}, 2));

      store.setSigningProgress({ status: 'signing', currentIndex: 1 });
      expect(useRemoteSignerStore.getState().signingProgress).toEqual({
        currentIndex: 1,
        totalTransactions: 2,
        status: 'signing',
      });

      store.setSigningProgress({ status: 'complete', currentIndex: 2 });
      expect(useRemoteSignerStore.getState().signingProgress).toEqual({
        currentIndex: 2,
        totalTransactions: 2,
        status: 'complete',
      });
    });

    it('supports the error branch with a message', () => {
      const store = useRemoteSignerStore.getState();
      store.setPendingRequest(makeRequest({}, 1));
      store.setSigningProgress({ status: 'error', error: 'user rejected' });

      expect(useRemoteSignerStore.getState().signingProgress).toEqual({
        currentIndex: 0,
        totalTransactions: 1,
        status: 'error',
        error: 'user rejected',
      });
    });

    it('merges partial updates for non-error fields (advancing the index)', () => {
      const store = useRemoteSignerStore.getState();
      store.setPendingRequest(makeRequest({}, 2));

      // A bare index bump merges over the existing progress without disturbing
      // the (error-free) status/total.
      store.setSigningProgress({ currentIndex: 1 });
      expect(useRemoteSignerStore.getState().signingProgress).toEqual({
        currentIndex: 1,
        totalTransactions: 2,
        status: 'reviewing',
      });
    });

    // FIXED (TASK-166 BUG3): setSigningProgress now drops a stale `error` message
    // whenever the merged status leaves 'error' (e.g. error -> signing on
    // recovery), honoring the SigningProgress contract (`error` is only
    // meaningful while status is 'error').
    it('leaving the error state drops the stale error message', () => {
      const store = useRemoteSignerStore.getState();
      store.setPendingRequest(makeRequest({}, 1));
      store.setSigningProgress({ status: 'error', error: 'boom' });

      // Recover: flip back to signing.
      store.setSigningProgress({ status: 'signing', currentIndex: 1 });

      // DESIRED: no stale error once we're no longer in the error state.
      expect(
        useRemoteSignerStore.getState().signingProgress.error
      ).toBeUndefined();
    });

    it('resets to idle and clears the request when set to null', () => {
      const store = useRemoteSignerStore.getState();
      store.setPendingRequest(makeRequest({}, 2));
      store.setSigningProgress({ status: 'signing', currentIndex: 1 });

      store.setPendingRequest(null);

      const state = useRemoteSignerStore.getState();
      expect(state.pendingRequest).toBeNull();
      expect(state.signingProgress).toEqual(INITIAL_PROGRESS);
    });

    it('replacing an in-flight request resets progress and drops any stale error', () => {
      const store = useRemoteSignerStore.getState();
      // First request advances into an error state.
      store.setPendingRequest(makeRequest({ id: 'req-first' }, 3));
      store.setSigningProgress({
        status: 'error',
        currentIndex: 2,
        error: 'boom',
      });

      // A brand-new request arrives while the previous one is errored.
      const next = makeRequest({ id: 'req-next' }, 1);
      store.setPendingRequest(next);

      const state = useRemoteSignerStore.getState();
      expect(state.pendingRequest).toBe(next);
      // Progress is fully reset for the new request — index/total/status…
      expect(state.signingProgress).toEqual({
        currentIndex: 0,
        totalTransactions: 1,
        status: 'reviewing',
      });
      // …and crucially no stale error carried over.
      expect(state.signingProgress.error).toBeUndefined();
    });

    it('setPendingRequest does not mark the request processed', () => {
      const request = makeRequest();
      useRemoteSignerStore.getState().setPendingRequest(request);
      // Presenting a request for review must not consume its replay-nonce;
      // only explicit markRequestProcessed does.
      expect(
        useRemoteSignerStore.getState().isRequestProcessed(request.id)
      ).toBe(false);
      expect(useRemoteSignerStore.getState().validateRequest(request)).toEqual({
        valid: true,
      });
    });
  });

  // -------------------------------------------------------------------------
  // 4. Saved data that could not be read is kept
  // -------------------------------------------------------------------------
  describe('saved data that could not be read', () => {
    const { SIGNER_CONFIG, PAIRED_SIGNERS, PROCESSED_REQUESTS } = STORAGE_KEYS;
    const SIGNERS_UNREADABLE =
      "Your paired signers couldn't be read, so nothing was changed. Try again.";
    const CONFIG_UNREADABLE =
      "This device's signer settings couldn't be read, so nothing was changed. Try again.";
    const config = {
      deviceId: 'voi-signer-saved',
      deviceName: 'Saved',
      requirePinPerTxn: true,
    };
    const signer = (deviceId: string): SignerDeviceInfo => ({
      deviceId,
      pairedAt: 1,
      addresses: [`ADDRESS-${deviceId}`],
    });
    const store = () => useRemoteSignerStore.getState();
    const stored = (key: string) => JSON.parse(mockAsyncStore.get(key)!);

    /** Hold every read that starts from now on; returns the release. */
    function holdReads(): () => void {
      let release: () => void = () => {};
      mockReadGate = new Promise((resolve) => (release = resolve));
      return () => {
        mockReadGate = null;
        release();
      };
    }

    /** Launch with the read of `key` failing `times` times. */
    async function launchWithFailedRead(key: string, times: number) {
      mockReadFailures.set(key, times);
      await store().initialize();
    }

    beforeEach(() => {
      runWipeResets();
      mockReadFailures.clear();
      mockReadGate = null;
      mockAsyncStore.set(SIGNER_CONFIG, JSON.stringify(config));
      mockAsyncStore.set(
        PAIRED_SIGNERS,
        JSON.stringify([['saved', signer('saved')]])
      );
      mockAsyncStore.set(PROCESSED_REQUESTS, JSON.stringify(['old-id']));
    });

    afterEach(() => {
      runWipeResets();
      mockReadFailures.clear();
      mockReadGate = null;
    });

    const loaded = () => ({
      [SIGNER_CONFIG]: store().signerConfig !== null,
      [PAIRED_SIGNERS]: store().pairedSigners.has('saved'),
      [PROCESSED_REQUESTS]: store().processedRequestIds.has('old-id'),
    });
    const keys = [SIGNER_CONFIG, PAIRED_SIGNERS, PROCESSED_REQUESTS];

    it.each(keys)(
      'a rejected read of %s leaves the other two loaded',
      async (key) => {
        await launchWithFailedRead(key, 1);
        expect(store().isInitialized).toBe(true);
        expect(loaded()).toEqual({
          [SIGNER_CONFIG]: true,
          [PAIRED_SIGNERS]: true,
          [PROCESSED_REQUESTS]: true,
          [key]: false,
        });
      }
    );

    it.each(keys)(
      'invalid JSON in %s leaves the other two loaded',
      async (key) => {
        mockAsyncStore.set(key, '{not json');
        await store().initialize();
        expect(store().isInitialized).toBe(true);
        expect(loaded()).toEqual({
          [SIGNER_CONFIG]: true,
          [PAIRED_SIGNERS]: true,
          [PROCESSED_REQUESTS]: true,
          [key]: false,
        });
      }
    );

    it('paired signers that are not valid JSON still allow pairing', async () => {
      mockAsyncStore.set(PAIRED_SIGNERS, '{not json');
      await store().initialize();
      await store().addPairedSigner(signer('new'));
      expect(new Map(stored(PAIRED_SIGNERS)).has('new')).toBe(true);
    });

    it('a pairing after a failed load keeps the saved one', async () => {
      await launchWithFailedRead(PAIRED_SIGNERS, 1);
      await store().addPairedSigner(signer('new'));
      expect(stored(PAIRED_SIGNERS)).toEqual([
        ['saved', signer('saved')],
        ['new', signer('new')],
      ]);
      expect([...store().pairedSigners.keys()]).toEqual(['saved', 'new']);
    });

    it('a slow second read does not undo a pairing that already landed', async () => {
      await launchWithFailedRead(PAIRED_SIGNERS, 1);
      const release = holdReads();
      const slow = store().addPairedSigner(signer('slow'));
      mockReadGate = null;
      await store().addPairedSigner(signer('fast'));
      release();
      await slow;
      expect([...store().pairedSigners.keys()]).toEqual([
        'saved',
        'fast',
        'slow',
      ]);
      expect(stored(PAIRED_SIGNERS)).toHaveLength(3);
    });

    it.each([
      ['addPairedSigner', () => store().addPairedSigner(signer('new'))],
      ['removePairedSigner', () => store().removePairedSigner('saved')],
      ['updateSignerActivity', () => store().updateSignerActivity('saved')],
      ['ensurePairedSignersLoaded', () => store().ensurePairedSignersLoaded()],
    ] as [string, () => Promise<void>][])(
      '%s rejects and writes nothing while the pairings cannot be read',
      async (_name, call) => {
        const before = mockAsyncStore.get(PAIRED_SIGNERS);
        await launchWithFailedRead(PAIRED_SIGNERS, Infinity);
        await expect(call()).rejects.toThrow(SIGNERS_UNREADABLE);
        expect(setItemMock).not.toHaveBeenCalled();
        expect(mockAsyncStore.get(PAIRED_SIGNERS)).toBe(before);
      }
    );

    it('removing a pairing after a failed load removes only that one', async () => {
      mockAsyncStore.set(
        PAIRED_SIGNERS,
        JSON.stringify([
          ['saved', signer('saved')],
          ['other', signer('other')],
        ])
      );
      await launchWithFailedRead(PAIRED_SIGNERS, 1);
      await store().removePairedSigner('saved');
      expect(stored(PAIRED_SIGNERS)).toEqual([['other', signer('other')]]);
    });

    it('ensurePairedSignersLoaded loads them, and reads nothing once loaded', async () => {
      await launchWithFailedRead(PAIRED_SIGNERS, 1);
      await store().ensurePairedSignersLoaded();
      expect(store().pairedSigners.has('saved')).toBe(true);

      const getItemMock = AsyncStorage.getItem as jest.Mock;
      getItemMock.mockClear();
      await store().ensurePairedSignersLoaded();
      expect(getItemMock).not.toHaveBeenCalled();
    });

    it('setting up the signer after a failed config read keeps its saved id', async () => {
      await launchWithFailedRead(SIGNER_CONFIG, 1);
      await store().initializeSignerConfig('New name');
      const expected = { ...config, deviceName: 'New name' };
      expect(stored(SIGNER_CONFIG)).toEqual(expected);
      expect(store().signerConfig).toEqual(expected);
    });

    it('keeps the saved id when the first save of the new name fails', async () => {
      await launchWithFailedRead(SIGNER_CONFIG, 1);
      setItemMock.mockImplementationOnce(async () => {
        throw new Error('disk full');
      });
      await expect(store().initializeSignerConfig('New name')).rejects.toThrow(
        'disk full'
      );
      await store().initializeSignerConfig('New name');
      expect(stored(SIGNER_CONFIG).deviceId).toBe(config.deviceId);
    });

    it('running setup again after the config was recovered keeps its saved id', async () => {
      await launchWithFailedRead(SIGNER_CONFIG, 1);
      await store().initializeSignerConfig('New name');
      // The mode switch that follows setup can fail, and the person tries again.
      await store().initializeSignerConfig('Newer name');
      expect(stored(SIGNER_CONFIG)).toEqual({
        ...config,
        deviceName: 'Newer name',
      });
    });

    it('setting up the signer generates an id when nothing was saved', async () => {
      mockAsyncStore.delete(SIGNER_CONFIG);
      await launchWithFailedRead(SIGNER_CONFIG, 1);
      await store().initializeSignerConfig('New name');
      expect(stored(SIGNER_CONFIG)).toEqual({
        deviceId: expect.stringMatching(/^voi-signer-/),
        deviceName: 'New name',
        requirePinPerTxn: false,
      });
    });

    it('renaming the signer after a failed config read renames the saved one', async () => {
      await launchWithFailedRead(SIGNER_CONFIG, 1);
      await store().updateSignerDeviceName('New name');
      expect(stored(SIGNER_CONFIG)).toEqual({
        ...config,
        deviceName: 'New name',
      });
    });

    it.each([
      ['initializeSignerConfig', () => store().initializeSignerConfig('New')],
      ['updateSignerDeviceName', () => store().updateSignerDeviceName('New')],
    ] as [string, () => Promise<void>][])(
      '%s rejects and writes nothing while the config cannot be read',
      async (_name, call) => {
        await launchWithFailedRead(SIGNER_CONFIG, Infinity);
        await expect(call()).rejects.toThrow(CONFIG_UNREADABLE);
        expect(setItemMock).not.toHaveBeenCalled();
        expect(stored(SIGNER_CONFIG)).toEqual(config);
      }
    );

    it('a processed id after a failed read is saved with the earlier ones', async () => {
      await launchWithFailedRead(PROCESSED_REQUESTS, 1);
      store().markRequestProcessed('new-id');
      await flush();
      expect(new Set(stored(PROCESSED_REQUESTS))).toEqual(
        new Set(['old-id', 'new-id'])
      );
      expect(store().isRequestProcessed('old-id')).toBe(true);
    });

    it('a processed id is saved with the earlier ones when a later read attempt works', async () => {
      // The launch read and the first two attempts fail.
      await launchWithFailedRead(PROCESSED_REQUESTS, 3);
      store().markRequestProcessed('new-id');
      await flush();
      expect(new Set(stored(PROCESSED_REQUESTS))).toEqual(
        new Set(['old-id', 'new-id'])
      );
      expect(store().isRequestProcessed('old-id')).toBe(true);
    });

    it('a processed id is saved even when the earlier ones cannot be read', async () => {
      // The launch read and all three attempts fail.
      await launchWithFailedRead(PROCESSED_REQUESTS, 4);
      store().markRequestProcessed('first');
      await flush();
      expect(stored(PROCESSED_REQUESTS)).toEqual(['first']);

      // Storage now matches memory, so the next mark has nothing to read.
      const getItemMock = AsyncStorage.getItem as jest.Mock;
      getItemMock.mockClear();
      store().markRequestProcessed('second');
      await flush();
      expect(getItemMock).not.toHaveBeenCalled();
      expect(stored(PROCESSED_REQUESTS)).toEqual(['first', 'second']);

      // Restart: only storage survives.
      useRemoteSignerStore.setState({
        processedRequestIds: new Set(),
        isInitialized: false,
      });
      await store().initialize();
      for (const id of ['first', 'second'])
        expect(store().validateRequest(makeRequest({ id }))).toEqual({
          valid: false,
          error: 'Request has already been processed',
        });
    });

    it('reads the saved ids again on the next mark when the write failed too', async () => {
      await launchWithFailedRead(PROCESSED_REQUESTS, 4);
      for (let i = 0; i < 3; i++)
        setItemMock.mockImplementationOnce(async () => {
          throw new Error('disk full');
        });
      store().markRequestProcessed('first');
      await flush();
      expect(setItemMock).toHaveBeenCalledTimes(3);
      expect(stored(PROCESSED_REQUESTS)).toEqual(['old-id']);

      store().markRequestProcessed('second');
      await flush();
      expect(new Set(stored(PROCESSED_REQUESTS))).toEqual(
        new Set(['old-id', 'first', 'second'])
      );
    });

    it('a wipe between read attempts stops them and writes nothing', async () => {
      await launchWithFailedRead(PROCESSED_REQUESTS, Infinity);
      const getItemMock = AsyncStorage.getItem as jest.Mock;
      getItemMock.mockClear();
      getItemMock.mockImplementationOnce(async () => {
        throw new Error('read failed');
      });
      getItemMock.mockImplementationOnce(async () => {
        runWipeResets();
        throw new Error('read failed');
      });
      store().markRequestProcessed('new-id');
      await flush();
      expect(getItemMock).toHaveBeenCalledTimes(2);
      expect(setItemMock).not.toHaveBeenCalled();
      expect(stored(PROCESSED_REQUESTS)).toEqual(['old-id']);
    });

    it('a write from before a wipe does not hide a failed read after it', async () => {
      await store().initialize();
      let finishWrite: () => void = () => {};
      setItemMock.mockImplementationOnce(
        () => new Promise<void>((resolve) => (finishWrite = resolve))
      );
      store().markRequestProcessed('before');
      await flush();
      expect(setItemMock).toHaveBeenCalledTimes(1);
      runWipeResets();
      await launchWithFailedRead(PROCESSED_REQUESTS, 1);
      finishWrite();
      await flush();

      store().markRequestProcessed('after');
      await flush();
      expect(new Set(stored(PROCESSED_REQUESTS))).toEqual(
        new Set(['old-id', 'after'])
      );
    });

    it.each([
      [
        'addPairedSigner',
        PAIRED_SIGNERS,
        () => store().addPairedSigner(signer('new')),
      ],
      [
        'ensurePairedSignersLoaded',
        PAIRED_SIGNERS,
        () => store().ensurePairedSignersLoaded(),
      ],
      [
        'initializeSignerConfig',
        SIGNER_CONFIG,
        () => store().initializeSignerConfig('New'),
      ],
      [
        'updateSignerDeviceName',
        SIGNER_CONFIG,
        () => store().updateSignerDeviceName('New'),
      ],
      [
        'markRequestProcessed',
        PROCESSED_REQUESTS,
        async () => {
          store().markRequestProcessed('new-id');
          await flush();
        },
      ],
    ] as [string, string, () => Promise<void>][])(
      '%s: a wipe during the second read installs and writes nothing',
      async (_name, key, call) => {
        await launchWithFailedRead(key, 1);
        const release = holdReads();
        const getItemMock = AsyncStorage.getItem as jest.Mock;
        getItemMock.mockClear();
        const settled = call().catch(() => undefined);
        await flush();
        expect(getItemMock).toHaveBeenCalledWith(key);
        runWipeResets();
        release();
        await settled;
        await __drainProcessedPersistChainForTests();
        expect(setItemMock).not.toHaveBeenCalled();
        expect(store().signerConfig).toBeNull();
        expect(store().pairedSigners.size).toBe(0);
        expect(store().processedRequestIds.size).toBe(0);
      }
    );

    it('a wipe forgets which reads failed', async () => {
      await launchWithFailedRead(PAIRED_SIGNERS, Infinity);
      runWipeResets();
      mockAsyncStore.clear();
      await expect(
        store().addPairedSigner(signer('new'))
      ).resolves.toBeUndefined();
      expect(stored(PAIRED_SIGNERS)).toEqual([['new', signer('new')]]);
    });
  });
});
