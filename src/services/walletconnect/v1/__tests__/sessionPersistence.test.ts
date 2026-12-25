// Tests for v1 session persistence across the AsyncStorage / SecureStore split
// (PLAN-260, TASK-258), run through the real `loadStoredSessions`:
//   - rows from before the split lose their key to secure storage, all of them,
//   - an EXISTING session still reconnects after that,
//   - a step that fails keeps the only copy of a key, and the next start retries,
//   - a row that can't restore a session is deleted with its key, alone,
//   - no key reaches logs on any path.

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();
let mockSecureGetThrows: Error | null = null;
let mockAsyncSetThrows: Error | null = null;
let mockSecureSetThrows: Error | null = null;

jest.mock('@/platform', () => ({
  secureStorage: {
    setItem: async (k: string, v: string) => {
      if (mockSecureSetThrows) throw mockSecureSetThrows;
      mockSecure.set(k, v);
    },
    getItem: async (k: string) => {
      if (mockSecureGetThrows) throw mockSecureGetThrows;
      return mockSecure.has(k) ? mockSecure.get(k)! : null;
    },
    deleteItem: async (k: string) => {
      mockSecure.delete(k);
    },
  },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: async (k: string, v: string) => {
      if (mockAsyncSetThrows) throw mockAsyncSetThrows;
      mockKv.set(k, v);
    },
    getItem: async (k: string) => (mockKv.has(k) ? mockKv.get(k)! : null),
    removeItem: async (k: string) => {
      mockKv.delete(k);
    },
    getAllKeys: async () => [...mockKv.keys()],
    multiRemove: async (keys: string[]) => {
      keys.forEach((k) => mockKv.delete(k));
    },
  },
}));

import { loadStoredSessions } from '../storedSessions';
import { putSessionKey, readSessionKeys } from '../sessionKeyStore';
import { WC_V1_SESSION_STORAGE_KEY, WC_V1_SESSION_KEY_SLOT } from '../config';
import {
  isRestorableV1Session,
  type WalletConnectV1LegacyPersistedSession,
} from '../types';
import { wipeEpoch } from '@/services/wipe/gate';

// Throwaway vectors.
const KEY_A = 'a1b2c3d4'.repeat(8);
const KEY_B = 'b1c2d3e4'.repeat(8);
const TOPIC_A = 'topic-a';
const TOPIC_B = 'topic-b';

const rowKey = (topic: string) => `${WC_V1_SESSION_STORAGE_KEY}:${topic}`;

const legacyRow = (
  topic: string,
  key: string,
  updatedAt = 1000
): WalletConnectV1LegacyPersistedSession => ({
  connected: true,
  accounts: ['ACCOUNT'],
  chainId: 416001,
  bridge: 'https://bridge.example',
  key,
  clientId: `client-${topic}`,
  clientMeta: null,
  peerId: `peer-${topic}`,
  peerMeta: null,
  handshakeId: 1,
  handshakeTopic: topic,
  updatedAt,
});

const putRow = (topic: string, row: unknown) =>
  mockKv.set(rowKey(topic), JSON.stringify(row));
const storedRow = (topic: string) => JSON.parse(mockKv.get(rowKey(topic))!);
const putKey = (topic: string, key: string) =>
  putSessionKey(topic, key, wipeEpoch());
const allRows = () => [...mockKv.values()].join('\n');
const load = () => loadStoredSessions(() => []);
const loadedTopics = async () =>
  (await load()).map(({ handshakeTopic }) => handshakeTopic);

let logged: string[];
beforeEach(() => {
  mockSecure.clear();
  mockKv.clear();
  mockSecureGetThrows = null;
  mockAsyncSetThrows = null;
  mockSecureSetThrows = null;
  logged = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    jest
      .spyOn(console, level)
      .mockImplementation((...args) => void logged.push(args.join(' ')));
  }
});
afterEach(() => jest.restoreAllMocks());

describe('a row that still holds its key', () => {
  it('loses the key and KEEPS the routing metadata', async () => {
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    await load();
    const { key: _dropped, ...metadata } = legacyRow(TOPIC_A, KEY_A);
    expect(storedRow(TOPIC_A)).toEqual(metadata);
  });

  it('leaves the key in the secure slot only, bound to its topic', async () => {
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    await load();
    expect(allRows()).not.toContain(KEY_A);
    expect([...mockSecure.keys()]).toEqual([WC_V1_SESSION_KEY_SLOT]);
    expect(await readSessionKeys()).toEqual([{ topic: TOPIC_A, key: KEY_A }]);
  });

  it('yields everything a reconnect needs, also at the next start', async () => {
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    const first = await load();
    expect(first).toEqual([legacyRow(TOPIC_A, KEY_A)]);
    expect(await load()).toEqual(first);
    expect(allRows()).not.toContain(KEY_A);
  });

  it('is migrated together with every other one', async () => {
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A, 9000));
    putRow(TOPIC_B, legacyRow(TOPIC_B, KEY_B, 500));
    expect(await loadedTopics()).toEqual([TOPIC_B, TOPIC_A]);
    expect(await readSessionKeys()).toHaveLength(2);
    expect(allRows()).not.toContain(KEY_A);
    expect(allRows()).not.toContain(KEY_B);
  });

  it('loses the key even when the secure slot ALREADY has it', async () => {
    // An earlier start wrote the slot and ended before it rewrote the row.
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    await putKey(TOPIC_A, KEY_A);
    expect((await load())[0].key).toBe(KEY_A);
    expect(allRows()).not.toContain(KEY_A);
  });

  it('loses a MALFORMED key too when the secure copy is valid', async () => {
    putRow(TOPIC_A, { ...legacyRow(TOPIC_A, KEY_A), key: 'not-a-valid-key' });
    await putKey(TOPIC_A, KEY_A);
    expect((await load())[0].key).toBe(KEY_A);
    expect(allRows()).not.toContain('not-a-valid-key');
  });
});

describe('a step that fails', () => {
  it('REGRESSION: a failed secure write does NOT strip the only remaining key', async () => {
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    mockSecureSetThrows = new Error('keystore unavailable');
    expect((await load())[0].key).toBe(KEY_A);
    expect(storedRow(TOPIC_A).key).toBe(KEY_A);

    mockSecureSetThrows = null;
    expect((await load())[0].key).toBe(KEY_A);
    expect(allRows()).not.toContain(KEY_A);
  });

  it('a failed row rewrite leaves the session working and retries at the next start', async () => {
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    mockAsyncSetThrows = new Error('write failed');
    expect((await load())[0].key).toBe(KEY_A);
    expect(storedRow(TOPIC_A).key).toBe(KEY_A);

    mockAsyncSetThrows = null;
    expect((await load())[0].key).toBe(KEY_A);
    expect(allRows()).not.toContain(KEY_A);
  });

  it('an unreadable slot on iOS deletes nothing', async () => {
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    const before = allRows();
    mockSecureGetThrows = new Error('locked');
    await expect(load()).rejects.toThrow('locked');
    expect(allRows()).toBe(before);
  });
});

describe('a row that can not restore a session', () => {
  it.each([
    ['is truncated', `{"bridge":"https://b.example","key":"${KEY_A}"`],
    ['is JSON null', 'null'],
    ['is a bare string', JSON.stringify(`stray ${KEY_A}`)],
    ['is a number', '42'],
    ['is a list', '[1,2,3]'],
    ['is incomplete', JSON.stringify({ connected: true, updatedAt: 999999 })],
    [
      'has a malformed key and no other',
      JSON.stringify({ ...legacyRow(TOPIC_B, KEY_B), key: 'zzzz' }),
    ],
  ])('is deleted when it %s, and a valid one is restored', async (_n, raw) => {
    mockKv.set(rowKey(TOPIC_B), raw);
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    expect(await loadedTopics()).toEqual([TOPIC_A]);
    expect([...mockKv.keys()]).toEqual([rowKey(TOPIC_A)]);
    expect(allRows()).not.toContain(KEY_A);
    expect(await readSessionKeys()).toEqual([{ topic: TOPIC_A, key: KEY_A }]);
  });

  it('takes its key with it', async () => {
    mockKv.set(rowKey(TOPIC_A), 'null');
    await putKey(TOPIC_A, KEY_A);
    expect(await load()).toEqual([]);
    expect(mockKv.size + mockSecure.size).toBe(0);
  });

  it('is deleted without a key anywhere, with no error logged', async () => {
    const { key: _dropped, ...keyless } = legacyRow(TOPIC_A, KEY_A);
    putRow(TOPIC_A, keyless);
    expect(await load()).toEqual([]);
    expect(mockKv.size).toBe(0);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe('no key reaches logs on any path', () => {
  it('migrating, failing, and discarding a slot and a row', async () => {
    putRow(TOPIC_A, legacyRow(TOPIC_A, KEY_A));
    mockKv.set(rowKey(TOPIC_B), `garbage ${KEY_B} key=${KEY_B}`);
    mockSecure.set(WC_V1_SESSION_KEY_SLOT, `garbage ${KEY_A} key=${KEY_A}`);
    mockAsyncSetThrows = new Error(`write failed ${KEY_A}`);
    await load();
    mockSecureGetThrows = new Error(`locked ${KEY_A}`);
    await expect(load()).rejects.toThrow();
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toMatch(/[0-9a-f]{64}|topic-/);
  });
});

describe('isRestorableV1Session — full reconnect contract', () => {
  it('accepts a complete row', () => {
    expect(isRestorableV1Session(legacyRow(TOPIC_A, KEY_A))).toBe(true);
  });

  it('REGRESSION: rejects a row that passes a SHALLOW check but cannot reconnect', () => {
    // bridge + handshakeTopic + accounts + chainId only: restored, it would
    // have an undefined clientId on a dead handshake topic — a session that
    // looks live but is unusable.
    expect(
      isRestorableV1Session({
        bridge: 'https://b.example',
        handshakeTopic: TOPIC_A,
        accounts: [],
        chainId: 416001,
      } as unknown as WalletConnectV1LegacyPersistedSession)
    ).toBe(false);
  });

  it.each([
    'connected',
    'accounts',
    'chainId',
    'bridge',
    'clientId',
    'peerId',
    'handshakeId',
    'handshakeTopic',
  ])('rejects a row missing %s', (field) => {
    const row = { ...legacyRow(TOPIC_A, KEY_A) } as Record<string, unknown>;
    delete row[field];
    expect(
      isRestorableV1Session(
        row as unknown as WalletConnectV1LegacyPersistedSession
      )
    ).toBe(false);
  });

  it('rejects empty-string bridge, clientId, peerId and handshakeTopic', () => {
    for (const field of ['bridge', 'clientId', 'peerId', 'handshakeTopic']) {
      const row = { ...legacyRow(TOPIC_A, KEY_A), [field]: '' };
      expect(
        isRestorableV1Session(row as WalletConnectV1LegacyPersistedSession)
      ).toBe(false);
    }
  });

  it('rejects null and undefined', () => {
    expect(isRestorableV1Session(null)).toBe(false);
    expect(isRestorableV1Session(undefined)).toBe(false);
  });

  it('does NOT require `key` — it no longer lives on the row', () => {
    const { key: _d, ...keyless } = legacyRow(TOPIC_A, KEY_A);
    expect(
      isRestorableV1Session(keyless as WalletConnectV1LegacyPersistedSession)
    ).toBe(true);
  });
});
