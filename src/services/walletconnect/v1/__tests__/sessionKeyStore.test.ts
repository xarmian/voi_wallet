// Unit tests for the WalletConnect v1 secure session-key store (PLAN-260, TASK-261).
//
// Proves the invariants the rest leans on:
//   - round-trip through the single constant slot, which holds a list,
//   - an entry is only ever read, replaced or removed under its own topic,
//   - a malformed entry fails closed and the others stay,
//   - every change runs after the one before it,
//   - what an unreadable slot means on Android and on iOS,
//   - and that no key material ever reaches a console call (DR-13).

jest.mock('@/platform', () => {
  const secure = new Map<string, string>();
  let throwOnGet: Error | null = null;
  return {
    __secure: secure,
    __reset: () => {
      secure.clear();
      throwOnGet = null;
    },
    __throwOnGet: (error: Error | null) => {
      throwOnGet = error;
    },
    secureStorage: {
      setItem: async (k: string, v: string) => {
        secure.set(k, v);
      },
      getItem: async (k: string) => {
        if (throwOnGet) {
          throw throwOnGet;
        }
        return secure.has(k) ? secure.get(k)! : null;
      },
      deleteItem: async (k: string) => {
        secure.delete(k);
      },
    },
  };
});

import { Platform } from 'react-native';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
  wipeEpoch,
} from '@/services/wipe/gate';
import {
  isValidV1SessionKey,
  keepSessionKeys,
  putSessionKey,
  readSessionKeys,
  removeSessionKey,
  deleteSessionKeySlot,
  sessionKeyWritesSettled,
} from '../sessionKeyStore';
import { WC_V1_SESSION_KEY_SLOT } from '../config';

const platformMock = jest.requireMock('@/platform') as {
  __secure: Map<string, string>;
  __reset: () => void;
  __throwOnGet: (error: Error | null) => void;
};

// Throwaway test vectors — not real session keys.
const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);
const TOPIC_A = 'topic-aaaa-1111';
const TOPIC_B = 'topic-bbbb-2222';

const write = (topic: string, key: string) =>
  putSessionKey(topic, key, wipeEpoch());
const readKey = async (topic: string) =>
  (await readSessionKeys()).find((entry) => entry.topic === topic)?.key ?? null;
const slot = () => platformMock.__secure.get(WC_V1_SESSION_KEY_SLOT);

beforeEach(() => {
  platformMock.__reset();
  jest.restoreAllMocks();
});

describe('isValidV1SessionKey', () => {
  it('accepts 64-char hex in either case', () => {
    expect(isValidV1SessionKey(KEY_A)).toBe(true);
    expect(isValidV1SessionKey('A1b2'.repeat(16))).toBe(true);
  });

  it('rejects wrong length, non-hex, and non-strings', () => {
    expect(isValidV1SessionKey('a'.repeat(63))).toBe(false);
    expect(isValidV1SessionKey('a'.repeat(65))).toBe(false);
    expect(isValidV1SessionKey('z'.repeat(64))).toBe(false);
    expect(isValidV1SessionKey('')).toBe(false);
    expect(isValidV1SessionKey(undefined)).toBe(false);
    expect(isValidV1SessionKey(null)).toBe(false);
    expect(isValidV1SessionKey(123)).toBe(false);
    expect(isValidV1SessionKey({ key: KEY_A })).toBe(false);
  });
});

describe('write / read round-trip', () => {
  it('returns the key for the bound topic and says it was added', async () => {
    await expect(write(TOPIC_A, KEY_A)).resolves.toBe(true);
    await expect(readKey(TOPIC_A)).resolves.toBe(KEY_A);
  });

  it('writes nothing when the same pair is there', async () => {
    await write(TOPIC_A, KEY_A);
    await expect(write(TOPIC_A, KEY_A)).resolves.toBe(false);
    await expect(readSessionKeys()).resolves.toHaveLength(1);
  });

  it('uses the single constant slot', async () => {
    await write(TOPIC_A, KEY_A);
    await write(TOPIC_B, KEY_B);
    expect([...platformMock.__secure.keys()]).toEqual([WC_V1_SESSION_KEY_SLOT]);
  });

  it('reads nothing when the slot is empty', async () => {
    await expect(readSessionKeys()).resolves.toEqual([]);
  });

  it('refuses to persist a malformed key or a missing topic', async () => {
    await expect(write(TOPIC_A, 'not-a-key')).rejects.toThrow();
    await expect(write('', KEY_A)).rejects.toThrow();
    expect(platformMock.__secure.size).toBe(0);
  });
});

describe('topic binding (DR-3)', () => {
  it('has no key for a DIFFERENT topic', async () => {
    await write(TOPIC_A, KEY_A);
    await expect(readKey(TOPIC_B)).resolves.toBeNull();
  });

  it('a newer pairing leaves the key of the older topic in place', async () => {
    await write(TOPIC_A, KEY_A);
    await write(TOPIC_B, KEY_B);
    await expect(readKey(TOPIC_B)).resolves.toBe(KEY_B);
    await expect(readKey(TOPIC_A)).resolves.toBe(KEY_A);
  });

  it('a new key for a topic replaces the one it had', async () => {
    await write(TOPIC_A, KEY_A);
    await write(TOPIC_B, KEY_B);
    await expect(write(TOPIC_A, KEY_B)).resolves.toBe(true);
    await expect(readSessionKeys()).resolves.toEqual([
      { topic: TOPIC_B, key: KEY_B },
      { topic: TOPIC_A, key: KEY_B },
    ]);
  });

  it('reads the one record an earlier version stored', async () => {
    platformMock.__secure.set(
      WC_V1_SESSION_KEY_SLOT,
      JSON.stringify({ topic: TOPIC_A, key: KEY_A })
    );
    await expect(readSessionKeys()).resolves.toEqual([
      { topic: TOPIC_A, key: KEY_A },
    ]);
  });

  it('skips a bad entry, and of two with one topic takes the first', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    platformMock.__secure.set(
      WC_V1_SESSION_KEY_SLOT,
      JSON.stringify([
        null,
        { topic: TOPIC_A, key: KEY_A },
        { topic: TOPIC_B, key: 'short' },
        { topic: TOPIC_A, key: KEY_B },
        { topic: '__proto__', key: KEY_B },
      ])
    );
    await expect(readSessionKeys()).resolves.toEqual([
      { topic: TOPIC_A, key: KEY_A },
      { topic: '__proto__', key: KEY_B },
    ]);
  });

  it('runs changes asked for at once one after the other', async () => {
    await Promise.all([
      write(TOPIC_A, KEY_A),
      write(TOPIC_B, KEY_B),
      write('topic-c', KEY_A),
      removeSessionKey(TOPIC_B),
    ]);
    await expect(readSessionKeys()).resolves.toEqual([
      { topic: TOPIC_A, key: KEY_A },
      { topic: 'topic-c', key: KEY_A },
    ]);
  });
});

describe('malformed envelopes fail closed (DR-10)', () => {
  it.each([
    ['not json at all', 'definitely-not-json'],
    ['a json scalar', '"just-a-string"'],
    ['null', 'null'],
    ['missing topic', JSON.stringify({ key: KEY_A })],
    ['blank topic', JSON.stringify({ topic: '', key: KEY_A })],
    ['missing key', JSON.stringify({ topic: TOPIC_A })],
    ['non-hex key', JSON.stringify({ topic: TOPIC_A, key: 'z'.repeat(64) })],
    ['short key', JSON.stringify({ topic: TOPIC_A, key: 'a'.repeat(32) })],
  ])('reads null for %s', async (_label, raw) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    platformMock.__secure.set(WC_V1_SESSION_KEY_SLOT, raw);
    await expect(readSessionKeys()).resolves.toEqual([]);
  });
});

describe('topic-conditional deletion (DR-3a)', () => {
  it('deletes the slot with its last entry', async () => {
    await write(TOPIC_A, KEY_A);
    await removeSessionKey(TOPIC_A);
    expect(slot()).toBeUndefined();
  });

  it('REGRESSION: leaves the entries of other topics intact', async () => {
    await write(TOPIC_A, KEY_A);
    await write(TOPIC_B, KEY_B);
    await removeSessionKey(TOPIC_B);
    await expect(readSessionKeys()).resolves.toEqual([
      { topic: TOPIC_A, key: KEY_A },
    ]);
    const before = slot();
    await removeSessionKey(TOPIC_B);
    expect(slot()).toBe(before);
  });

  it('clears an unparseable slot, which is useless to everyone', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    platformMock.__secure.set(WC_V1_SESSION_KEY_SLOT, 'garbage');
    await removeSessionKey(TOPIC_A);
    expect(slot()).toBeUndefined();
  });

  it('is a no-op on an empty slot', async () => {
    await expect(removeSessionKey(TOPIC_A)).resolves.toBeUndefined();
  });

  it('deleteSessionKeySlot clears every entry', async () => {
    await write(TOPIC_A, KEY_A);
    await write(TOPIC_B, KEY_B);
    await deleteSessionKeySlot();
    expect(slot()).toBeUndefined();
  });

  it('keepSessionKeys asks for the topics only when the earlier writes are done', async () => {
    await write(TOPIC_A, KEY_A);
    const stored: string[] = [];
    const writing = write(TOPIC_B, KEY_B).then(() => stored.push(TOPIC_B));
    await Promise.all([writing, keepSessionKeys(async () => stored)]);
    await expect(readSessionKeys()).resolves.toEqual([
      { topic: TOPIC_B, key: KEY_B },
    ]);
  });
});

describe('a wipe', () => {
  afterEach(() => closeWipeWindow());

  it('a key put from before it is not written', async () => {
    const epoch = wipeEpoch();
    openWipeWindow();
    runWipeResets();
    await expect(putSessionKey(TOPIC_A, KEY_A, epoch)).resolves.toBe(false);
    closeWipeWindow();
    await expect(putSessionKey(TOPIC_A, KEY_A, epoch)).resolves.toBe(false);
    expect(slot()).toBeUndefined();
  });

  it('a removal during it deletes the slot and writes no other key back', async () => {
    await write(TOPIC_A, KEY_A);
    await write(TOPIC_B, KEY_B);
    openWipeWindow();
    runWipeResets();
    await removeSessionKey(TOPIC_A);
    expect(slot()).toBeUndefined();
  });

  it('settles after the writes asked for before it, also failed ones', async () => {
    const bad = write(TOPIC_A, 'bad').catch(() => {});
    const good = write(TOPIC_A, KEY_A);
    await sessionKeyWritesSettled();
    expect(slot()).toBeDefined();
    await Promise.all([bad, good]);
  });
});

describe('an unreadable slot', () => {
  const unreadable = new Error(
    'Secure storage read failed: a stored item is present but unreadable'
  );
  const realOS = Platform.OS;
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    platformMock.__secure.set(WC_V1_SESSION_KEY_SLOT, 'unreadable');
    platformMock.__throwOnGet(unreadable);
  });
  afterEach(() => {
    Platform.OS = realOS;
  });

  it('on Android is deleted and reads as empty', async () => {
    Platform.OS = 'android';
    await expect(readSessionKeys()).resolves.toEqual([]);
    expect(slot()).toBeUndefined();
  });

  it('on iOS throws from a read and stays', async () => {
    Platform.OS = 'ios';
    await expect(readSessionKeys()).rejects.toThrow(unreadable);
    await expect(removeSessionKey(TOPIC_A)).rejects.toThrow(unreadable);
    await expect(keepSessionKeys(async () => [])).rejects.toThrow(unreadable);
    await expect(write(TOPIC_A, KEY_A)).rejects.toThrow(unreadable);
    expect(slot()).toBe('unreadable');
  });

  it('on iOS is replaced by a put that has the keys of the open connections', async () => {
    Platform.OS = 'ios';
    const open = [
      { topic: TOPIC_A, key: KEY_A },
      { topic: TOPIC_B, key: KEY_B },
    ];
    await expect(
      putSessionKey(TOPIC_B, KEY_B, wipeEpoch(), () => open)
    ).resolves.toBe(true);
    expect(JSON.parse(slot()!)).toEqual(open);
  });
});

describe('no key material reaches logs (DR-13)', () => {
  it('logs a fixed message and never the payload when discarding a bad record', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});

    // A malformed payload that nonetheless embeds a key, in both the bare form
    // and the `key=<hex>` URI form.
    platformMock.__secure.set(
      WC_V1_SESSION_KEY_SLOT,
      `{ broken json, key=${KEY_A}, ${KEY_A} }`
    );
    await expect(readSessionKeys()).resolves.toEqual([]);

    const logged = [...warn.mock.calls, ...error.mock.calls, ...log.mock.calls]
      .flat()
      .map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg)))
      .join(' ');

    expect(logged).not.toContain(KEY_A);
    expect(logged).not.toMatch(/[0-9a-f]{64}/i);
    expect(warn).toHaveBeenCalledWith(
      'WC v1 SessionKeyStore: discarding malformed stored record'
    );
  });

  it('does not log the key on a successful round-trip', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});

    await write(TOPIC_A, KEY_A);
    await readSessionKeys();
    await removeSessionKey(TOPIC_A);

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});
