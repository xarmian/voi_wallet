/**
 * TASK-469: wipeAllLocalData removes every general-storage key that is not on
 * the allow-list, reads storage back and reports any key still present (names
 * only), deletes leftover secure items, and resets in-memory stores before the
 * first delete so a late store write cannot bring a removed key back.
 *
 * AsyncStorage and the platform storage share one in-memory map here, as they
 * share one native store on mobile.
 */
const mockPlain = new Map<string, string>();
const mockSecure = new Map<string, string>();
const mockEvents: string[] = [];
let mockStickyKeys = new Set<string>();
let mockListFailure = false;
let mockSecureDeleteFailures = new Set<string>();
// Like the mobile adapter: the presence marker goes even when the delete fails.
let mockDropMarkerOnDelete = false;
let mockListFailuresLeft = 0;
// General-storage keys whose read or write rejects.
let mockFailingReads = new Set<string>();
let mockFailingWrites = new Set<string>();
let mockNonce = 0;

jest.mock('@/platform', () => ({
  crypto: {
    getRandomBytes: async (n: number) =>
      Uint8Array.from({ length: n }, () => ++mockNonce % 256),
    sha256: async () => 'test',
    randomUUID: () => 'test-id',
  },
  secureStorage: {
    getItem: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockSecure.set(key, value);
    }),
    deleteItem: jest.fn(async (key: string) => {
      try {
        if (mockSecureDeleteFailures.has(key))
          throw new Error('secure delete failed');
        mockEvents.push(`secure-delete:${key}`);
        mockSecure.delete(key);
      } finally {
        if (mockDropMarkerOnDelete)
          mockPlain.delete(`__voi_ss_present__${key}`);
      }
    }),
  },
  storage: {
    getItem: jest.fn(async (key: string) => {
      if (mockFailingReads.has(key)) throw new Error('read failed');
      return mockPlain.get(key) ?? null;
    }),
    setItem: jest.fn(async (key: string, value: string) => {
      if (mockFailingWrites.has(key)) throw new Error('write failed');
      mockPlain.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      mockEvents.push(`remove:${key}`);
      mockPlain.delete(key);
    }),
    multiRemove: jest.fn(async (keys: string[]) => {
      mockEvents.push('multi-remove');
      keys.forEach((key) => {
        if (!mockStickyKeys.has(key)) mockPlain.delete(key);
      });
    }),
    getAllKeys: jest.fn(async () => {
      if (mockListFailure) throw new Error('list failed');
      if (mockListFailuresLeft > 0) {
        mockListFailuresLeft -= 1;
        throw new Error('list failed');
      }
      return [...mockPlain.keys()];
    }),
  },
  biometrics: {},
  deviceId: {},
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockPlain.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      mockPlain.set(key, value);
    },
    removeItem: async (key: string) => {
      mockPlain.delete(key);
    },
    multiRemove: async (keys: string[]) => {
      keys.forEach((key) => mockPlain.delete(key));
    },
    getAllKeys: async () => [...mockPlain.keys()],
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    clearAllWallets: jest.fn(async () => {
      mockPlain.delete('voi_wallet_metadata');
      mockEvents.push('clear-all-wallets');
    }),
    hasWalletWithAccountsStrict: jest.fn(async () => false),
  },
}));
// The notifications service is loaded only by its own tests below.
const mockDismissAll = jest.fn(async (): Promise<void> => {});
const mockSetBadgeCount = jest.fn(
  async (_count: number): Promise<boolean> => true
);
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  clearLastNotificationResponse: jest.fn(),
  dismissAllNotificationsAsync: () => mockDismissAll(),
  setBadgeCountAsync: (count: number) => mockSetBadgeCount(count),
  AndroidImportance: { HIGH: 4, DEFAULT: 3 },
}));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('react-native-toast-message', () => ({
  __esModule: true,
  default: { show: jest.fn(), hide: jest.fn() },
}));
jest.mock('@/services/wallet/ownKeyCustody', () => ({
  probeOwnKey: jest.fn(),
}));
jest.mock('@/services/supabase', () => ({
  getSupabaseClient: () => null,
  isSupabaseConfigured: () => false,
  setDeviceId: jest.fn(),
}));
const mockEnvoiLookup: {
  resolve?: (value: unknown) => void;
} = {};
jest.mock('@/services/envoi', () => ({
  __esModule: true,
  getEnvoi: () => require('@/services/envoi').EnvoiService.forNetwork(),
  EnvoiService: {
    forNetwork: () => ({
      isServiceEnabled: () => true,
      setEnabled: () => {},
      getAddress: () =>
        new Promise((resolve) => {
          mockEnvoiLookup.resolve = resolve;
        }),
    }),
  },
}));

// The app cache as an in-memory file tree, with the expo-file-system 58 calls
// the wipe makes: Directory exists, list and parentDirectory, and a delete that
// throws when the path is absent and removes a directory with everything in it.
const MOCK_CACHE = 'file:///cache';
const mockDirs = new Set<string>();
const mockFiles = new Set<string>();
// Directory or file URIs whose delete throws, never settles, or returns
// without removing anything.
let mockDeleteFailures = new Set<string>();
let mockDeleteHangs = new Set<string>();
let mockDeleteIgnored = new Set<string>();

jest.mock('expo-file-system', () => {
  const join = (...parts: (string | { uri: string })[]) =>
    parts
      .map((p) => (typeof p === 'string' ? p : p.uri))
      .map((p) => p.replace(/\/+$/, ''))
      .join('/');
  const parentOf = (uri: string) => uri.slice(0, uri.lastIndexOf('/'));
  const remove = (uri: string, exists: boolean) => {
    if (mockDeleteFailures.has(uri)) throw new Error('delete failed');
    if (mockDeleteHangs.has(uri)) return new Promise<void>(() => {});
    if (!exists) throw new Error('path does not exist');
    if (mockDeleteIgnored.has(uri)) return undefined;
    mockEvents.push(`fs-delete:${uri}`);
    mockFiles.delete(uri);
    mockDirs.delete(uri);
    for (const f of [...mockFiles])
      if (f.startsWith(`${uri}/`)) mockFiles.delete(f);
    for (const d of [...mockDirs])
      if (d.startsWith(`${uri}/`)) mockDirs.delete(d);
    return undefined;
  };
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(...parts);
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    delete() {
      return remove(this.uri, this.exists);
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(...parts);
    }
    get exists() {
      return mockDirs.has(this.uri);
    }
    get parentDirectory() {
      return new Directory(parentOf(this.uri));
    }
    delete() {
      return remove(this.uri, this.exists);
    }
    list() {
      return [
        ...[...mockDirs]
          .filter((d) => parentOf(d) === this.uri)
          .map((d) => new Directory(d)),
        ...[...mockFiles]
          .filter((f) => parentOf(f) === this.uri)
          .map((f) => new File(f)),
      ];
    }
  }
  return {
    File,
    Directory,
    Paths: {
      get cache() {
        return new Directory(MOCK_CACHE);
      },
      get document() {
        return new Directory('file:///container/Documents');
      },
    },
  };
});

// The library caches the wipe clears last: expo-image's disk and memory
// caches, the image-colors memory cache and the local native module. Each call
// is recorded in mockEvents.
let mockImageCacheResults = { disk: true, memory: true };
let mockWebDataHangs = false;
let mockNativeUnavailable = false;
jest.mock('expo-image', () => ({
  Image: {
    clearDiskCache: async () => {
      mockEvents.push('cache-call:image-disk');
      return mockImageCacheResults.disk;
    },
    clearMemoryCache: async () => {
      mockEvents.push('cache-call:image-memory');
      return mockImageCacheResults.memory;
    },
  },
}));
jest.mock('react-native-image-colors', () => ({
  cache: {
    clear: () => {
      mockEvents.push('cache-call:image-colors');
      return true;
    },
  },
}));
jest.mock('../../../../modules/voi-wipe-caches', () => {
  // The real index, which finds no native module under jest.
  const actual = jest.requireActual('../../../../modules/voi-wipe-caches');
  return {
    clearWebData: () => {
      mockEvents.push('cache-call:web-data');
      if (mockNativeUnavailable) return actual.clearWebData();
      if (mockWebDataHangs) return new Promise<boolean>(() => {});
      return Promise.resolve(true);
    },
    clearHttpCache: () => {
      mockEvents.push('cache-call:http');
      if (mockNativeUnavailable) return actual.clearHttpCache();
      return Promise.resolve(true);
    },
  };
});

jest.mock('react-native-webview', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    WebView: () => {
      React.useEffect(() => {
        mockEvents.push('webview-mount');
        return () => mockEvents.push('webview-unmount');
      }, []);
      return React.createElement(View, { testID: 'webview' });
    },
  };
});
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import React from 'react';
import { act, render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { encodeBase64 } from 'tweetnacl-util';
import {
  readThreadCache,
  writeThreadCache,
} from '@/services/messaging/threadCache';
import ThemedWebView from '@/components/common/ThemedWebView';
import { redactKeyName } from '../allowList';
import { wipeAllLocalData } from '../index';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { registerWipeReset } from '../gate';
import { useFriendsStore } from '@/store/friendsStore';
import { WipeCachesIncompleteError, WipeIncompleteError } from '@/types/wallet';

// Kept by the allow-list (one of each kind) and the wipe's own bookkeeping.
const KEPT = {
  '@voi_wallet_theme_mode': 'dark',
  '@voi_wallet_nft_theme_enabled': 'true',
  voi_selected_network: 'voi-mainnet',
  '@wallet-asset-sort-by': 'value',
  '@voi_wallet_slippage_tolerance': '1',
  '@update/dismissedUpdateId': 'u1',
  'experimental-features': '{}',
  voi_rate_limits: '{}',
  voi_device_installation_id: 'device',
  __voi_encryption_key__: 'k',
  __voi_ss_present__voi_device_installation_id: '1',
} as const;
const ADDRESS = 'A'.repeat(58);
// Wiped by default: the previous wallet's data, plus a key nothing knows about.
const WIPED = {
  '@friends/list': '[{"envoiName":"bob"}]',
  [`@messages/${ADDRESS}`]: '{}',
  [`@claimable/hidden/${ADDRESS}`]: '[]',
  '@voi_wallet_nft_theme': '{"nftData":{"contractId":1}}',
  '@voi_wallet_nft_theme_colors': '{}',
  '@voi_wallet_balance_cache_v2': '{}',
  // What the retired combined view stored is the previous wallet's too.
  '@wallet-asset-network-filter': 'all',
  '@voi_wallet_token_mappings': '[]',
  '@voi_wallet_token_mappings_timestamp': '1',
  'wc@2:core:0.3//keychain': '{}',
  '@voiwallet:wc_v1_sessions:topic': '{}',
  pin_setup_pending: '1',
  voi_reconcile_recovery_required: '1',
  some_unknown_key: 'x',
} as const;

const seed = (entries: Record<string, string>) => {
  for (const [key, value] of Object.entries(entries)) mockPlain.set(key, value);
};
const remainingKeys = () => [...mockPlain.keys()].sort();

beforeEach(() => {
  mockPlain.clear();
  mockSecure.clear();
  mockEvents.length = 0;
  mockStickyKeys = new Set();
  mockListFailure = false;
  mockSecureDeleteFailures = new Set();
  mockDropMarkerOnDelete = false;
  mockListFailuresLeft = 0;
  mockFailingReads = new Set();
  mockFailingWrites = new Set();
  mockNonce = 0;
  mockEnvoiLookup.resolve = undefined;
  useFriendsStore.setState({ friends: [], isInitialized: false });
  mockDirs.clear();
  mockDirs.add(MOCK_CACHE);
  mockFiles.clear();
  mockDeleteFailures = new Set();
  mockDeleteHangs = new Set();
  mockDeleteIgnored = new Set();
  mockImageCacheResults = { disk: true, memory: true };
  mockWebDataHangs = false;
  mockNativeUnavailable = false;
});

// A delete still refused when a test ends leaves its name in the wipe's
// in-process set of unconfirmed deletes; a clean wipe lets it go, so it does
// not reach the next test.
afterEach(async () => {
  if (mockSecureDeleteFailures.size === 0) return;
  mockSecureDeleteFailures = new Set();
  mockFailingReads = new Set();
  mockFailingWrites = new Set();
  await wipeAllLocalData().catch(() => undefined);
});

describe('wipe by default', () => {
  test('only allow-listed keys and the wipe bookkeeping remain', async () => {
    seed(KEPT);
    seed(WIPED);
    await wipeAllLocalData();
    expect(remainingKeys()).toEqual(
      [
        ...Object.keys(KEPT),
        'voi_push_unsubscribe_pending',
        'voi_secure_wiped',
      ].sort()
    );
    expect(mockPlain.get('@voi_wallet_theme_mode')).toBe('dark');
  });

  test('a key still present after the sweep and its retry is reported by name, and the request stays', async () => {
    seed(WIPED);
    mockStickyKeys = new Set([`@messages/${ADDRESS}`, 'some_unknown_key']);
    const error = await wipeAllLocalData().then(
      () => undefined,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(WipeIncompleteError);
    const keys = (error as WipeIncompleteError).keys;
    expect(keys).toContain('some_unknown_key');
    // Per-address names keep their prefix; the address itself is redacted.
    expect(keys).toContain('@messages/AAAAAA…[redacted]');
    expect(keys.join(' ')).not.toContain(ADDRESS);
    expect(mockPlain.get('voi_wipe_intent')).toBe('1');
  });

  test('a storage listing that fails is incomplete, never "nothing left"', async () => {
    seed(WIPED);
    mockListFailure = true;
    await expect(wipeAllLocalData()).rejects.toMatchObject({
      name: 'WipeIncompleteError',
      keys: expect.arrayContaining(['storage_keys']),
    });
    expect(mockPlain.get('voi_wipe_intent')).toBe('1');
  });
});

describe('secure leftovers', () => {
  test('finds a reused iOS thread key after its history is cleared', async () => {
    const name = 'voi_messages_key_' + ADDRESS;
    const marker = '@messages/key/' + ADDRESS;
    const blob = '@messages/rows/' + ADDRESS + '/chats';
    const key = encodeBase64(new Uint8Array(32));
    mockSecure.set(name, key);
    await readThreadCache(ADDRESS);
    await expect(writeThreadCache(ADDRESS, {})).resolves.toBe(true);
    expect([...mockPlain.keys()]).toEqual([marker, blob]);
    expect(mockSecure.get(name)).toBe(key);
    mockPlain.delete(blob);
    await wipeAllLocalData();
    expect(mockSecure.has(name)).toBe(false);
    expect(mockPlain.has(marker)).toBe(false);

    mockSecure.set(name, key);
    // A wipe also ends what was loaded.
    await expect(writeThreadCache(ADDRESS, {})).resolves.toBe(false);
    await readThreadCache(ADDRESS);
    await writeThreadCache(ADDRESS, {});
    expect(mockPlain.get(marker)).toBe('1');
  });

  test('sweeps history rows, and names one that stays without the address', async () => {
    const rows = ['0', '12', 'x3', 'chats'].map(
      (part) => `@messages/rows/${ADDRESS}/${part}`
    );
    seed(Object.fromEntries(rows.map((row) => [row, 'vmc1:row'])));
    mockStickyKeys = new Set([rows[2]]);
    const error = await wipeAllLocalData().catch((e: unknown) => e);
    expect(rows.filter((row) => mockPlain.has(row))).toEqual([rows[2]]);
    expect((error as WipeIncompleteError).keys).toEqual([
      '@messages/rows/AAAAAA…[redacted]',
    ]);
    for (const row of rows) expect(redactKeyName(row)).not.toContain(ADDRESS);
  });

  test('deletes thread keys with no Android sentinel, including a key without rows', async () => {
    const other = 'B'.repeat(58);
    mockSecure.set('voi_messages_key_' + ADDRESS, 'key');
    mockSecure.set('voi_messages_key_' + other, 'key');
    seed({
      ['@messages/' + ADDRESS]: 'vmc1:rows',
      ['@messages/key/' + other]: '1',
    });
    await wipeAllLocalData();
    expect(
      [...mockSecure.keys()].filter((key) =>
        key.startsWith('voi_messages_key_')
      )
    ).toEqual([]);
    expect(mockPlain.has('@messages/key/' + other)).toBe(false);
  });

  test.each([
    ['legacy', '{"A":{"messages":[{"content":"hello"}]}}'],
    ['encrypted', 'vmc1:rows'],
  ])(
    'sweeps %s history and keeps the marker until the key is deleted',
    async (_, value) => {
      const name = 'voi_messages_key_' + ADDRESS;
      const marker = '@messages/key/' + ADDRESS;
      const blob = '@messages/' + ADDRESS;
      mockSecure.set(name, 'key');
      seed({ [blob]: value, [marker]: '1' });
      mockSecureDeleteFailures.add(name);
      await expect(wipeAllLocalData()).rejects.toMatchObject({
        name: 'WipeIncompleteError',
        keys: ['voi_messages_key_AAAAAA…[redacted]'],
      });
      expect(mockPlain.has(blob)).toBe(false);
      expect(mockPlain.get(marker)).toBe('1');
      expect(mockSecure.has(name)).toBe(true);
      expect(mockPlain.get('voi_wipe_secure_leftovers')).toBe(
        JSON.stringify([name])
      );

      mockSecureDeleteFailures.clear();
      await wipeAllLocalData();
      expect(mockSecure.has(name)).toBe(false);
      expect(mockPlain.has(marker)).toBe(false);
      expect(mockPlain.has('voi_wipe_secure_leftovers')).toBe(false);
    }
  );

  test('keeps the thread key reference through a failed listing for the next wipe', async () => {
    mockSecure.set('voi_messages_key_' + ADDRESS, 'key');
    seed({ ['@messages/key/' + ADDRESS]: '1' });
    mockListFailuresLeft = 1;
    await expect(wipeAllLocalData()).rejects.toThrow();
    await wipeAllLocalData();
    expect(mockSecure.has('voi_messages_key_' + ADDRESS)).toBe(false);
  });

  test('the custom network token record is deleted by name, and the custom network list is swept', async () => {
    mockSecure.set(
      'voi_custom_network_tokens',
      '{"custom-0707070707070707":{"algod":"t","indexer":""}}'
    );
    seed({ '@voi_wallet_custom_networks': '{"v":1,"networks":[]}' });
    await wipeAllLocalData();
    expect(mockSecure.has('voi_custom_network_tokens')).toBe(false);
    expect(mockPlain.has('@voi_wallet_custom_networks')).toBe(false);
  });

  test.each([
    [
      'a custom network id is reset to the default',
      'custom-0707070707070707',
      'voi-mainnet',
    ],
    ['a built-in id is kept', 'algorand-mainnet', 'algorand-mainnet'],
  ])('the saved network: %s', async (_what, saved, after) => {
    seed({ voi_selected_network: saved });
    await wipeAllLocalData();
    expect(mockPlain.get('voi_selected_network')).toBe(after);
  });

  test('known leftover secure items and items behind a leftover presence marker are deleted', async () => {
    mockSecure.set('voi_wc_v1_session_key', 'k');
    mockSecure.set('voi_transaction_cache', '[]');
    mockSecure.set('voi_orphan_item', 'v');
    mockSecure.set('voi_device_installation_id', 'device');
    seed({
      __voi_ss_present__voi_orphan_item: '1',
      __voi_ss_present__voi_device_installation_id: '1',
    });
    await wipeAllLocalData();
    expect(mockSecure.has('voi_wc_v1_session_key')).toBe(false);
    expect(mockSecure.has('voi_transaction_cache')).toBe(false);
    expect(mockSecure.has('voi_orphan_item')).toBe(false);
    expect(mockPlain.has('__voi_ss_present__voi_orphan_item')).toBe(false);
    // The device id and its presence marker are kept.
    expect(mockSecure.get('voi_device_installation_id')).toBe('device');
    expect(mockPlain.get('__voi_ss_present__voi_device_installation_id')).toBe(
      '1'
    );
  });

  test('a leftover secure item that cannot be deleted is unresolved, and its presence marker stays', async () => {
    mockSecure.set('voi_orphan_item', 'v');
    seed({ __voi_ss_present__voi_orphan_item: '1' });
    mockSecureDeleteFailures = new Set(['voi_orphan_item']);
    await expect(wipeAllLocalData()).rejects.toMatchObject({
      name: 'WipeIncompleteError',
      keys: expect.arrayContaining(['voi_orphan_item']),
    });
    expect(mockPlain.get('__voi_ss_present__voi_orphan_item')).toBe('1');
  });

  test('a failed first listing keeps the marker of an item it never reached, and the retry deletes that item', async () => {
    mockSecure.set('voi_orphan_item', 'v');
    seed({ __voi_ss_present__voi_orphan_item: '1' });
    mockListFailuresLeft = 1;
    await expect(wipeAllLocalData()).rejects.toMatchObject({
      name: 'WipeIncompleteError',
      keys: expect.arrayContaining(['storage_keys']),
    });
    expect(mockSecure.has('voi_orphan_item')).toBe(true);
    expect(mockPlain.get('__voi_ss_present__voi_orphan_item')).toBe('1');

    await wipeAllLocalData();
    expect(mockSecure.has('voi_orphan_item')).toBe(false);
    expect(mockPlain.has('__voi_ss_present__voi_orphan_item')).toBe(false);
  });

  test('a leftover whose delete fails is recorded by name, and the retry deletes it although its marker is gone', async () => {
    mockDropMarkerOnDelete = true;
    mockSecure.set('voi_orphan_item', 'secret-value');
    seed({ __voi_ss_present__voi_orphan_item: '1' });
    mockSecureDeleteFailures = new Set(['voi_orphan_item']);
    await expect(wipeAllLocalData()).rejects.toMatchObject({
      name: 'WipeIncompleteError',
      keys: expect.arrayContaining(['voi_orphan_item']),
    });
    // The adapter dropped the marker; the record still names the item.
    expect(mockPlain.has('__voi_ss_present__voi_orphan_item')).toBe(false);
    const record = mockPlain.get('voi_wipe_secure_leftovers') ?? '';
    expect(JSON.parse(record)).toEqual(['voi_orphan_item']);
    expect(record).not.toContain('secret-value');

    mockSecureDeleteFailures = new Set();
    await wipeAllLocalData();
    expect(mockSecure.has('voi_orphan_item')).toBe(false);
    // Cleared only now that the wipe is complete.
    expect(mockPlain.has('voi_wipe_secure_leftovers')).toBe(false);
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);
  });
});

describe('a failed leftover delete the record could not keep', () => {
  // The adapter drops the marker and the record holds nothing for the item:
  // only this process still knows the name, and its retry deletes the item.
  const firstWipeFailsWith = async (failing: 'read' | 'write') => {
    mockDropMarkerOnDelete = true;
    mockSecure.set('voi_orphan_item', 'v');
    seed({ __voi_ss_present__voi_orphan_item: '1' });
    mockSecureDeleteFailures = new Set(['voi_orphan_item']);
    if (failing === 'read')
      mockFailingReads = new Set(['voi_wipe_secure_leftovers']);
    else mockFailingWrites = new Set(['voi_wipe_secure_leftovers']);
    await expect(wipeAllLocalData()).rejects.toMatchObject({
      name: 'WipeIncompleteError',
      keys: expect.arrayContaining([
        'voi_orphan_item',
        'voi_wipe_secure_leftovers',
      ]),
    });
    expect(mockPlain.has('__voi_ss_present__voi_orphan_item')).toBe(false);
    expect(mockPlain.has('voi_wipe_secure_leftovers')).toBe(false);
    mockSecureDeleteFailures = new Set();
    mockFailingReads = new Set();
    mockFailingWrites = new Set();
  };

  test('an unreadable record: a retry in the same process still deletes the item', async () => {
    await firstWipeFailsWith('read');
    await wipeAllLocalData();
    expect(mockSecure.has('voi_orphan_item')).toBe(false);
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);

    // Confirmed deleted, so the name is let go: the next wipe does not ask.
    mockEvents.length = 0;
    await wipeAllLocalData();
    expect(mockEvents).not.toContain('secure-delete:voi_orphan_item');
  });

  test('a record write that fails: a retry in the same process still deletes the item', async () => {
    await firstWipeFailsWith('write');
    await wipeAllLocalData();
    expect(mockSecure.has('voi_orphan_item')).toBe(false);
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);
  });
});

describe('in-memory state', () => {
  test('registered resets run after the request is recorded and before the first delete', async () => {
    seed(WIPED);
    const unregister = registerWipeReset('probe', () => {
      mockEvents.push('reset');
    });
    try {
      await wipeAllLocalData();
    } finally {
      unregister();
    }
    const firstDelete = mockEvents.findIndex(
      (e) =>
        e === 'multi-remove' ||
        e.startsWith('secure-delete:') ||
        e.startsWith('remove:')
    );
    expect(mockEvents.indexOf('reset')).toBeGreaterThanOrEqual(0);
    expect(mockEvents.indexOf('reset')).toBeLessThan(firstDelete);
  });

  /** Start adding carol; resolves once the name lookup is under way. */
  async function startAdding() {
    mockEnvoiLookup.resolve = undefined;
    const adding = useFriendsStore.getState().addFriend('carol', 'voi-mainnet');
    adding.catch(() => undefined);
    // The store reads its saved list before it looks the name up.
    for (let i = 0; i < 1000 && !mockEnvoiLookup.resolve; i++)
      await Promise.resolve();
    expect(mockEnvoiLookup.resolve).toBeDefined();
    return { adding };
  }

  test('the friends store is back at its initial state', async () => {
    useFriendsStore.setState({
      friends: [{ envoiName: 'bob' } as never],
      isInitialized: true,
    });
    seed(WIPED);
    await wipeAllLocalData();
    expect(useFriendsStore.getState().friends).toEqual([]);
    expect(useFriendsStore.getState().isInitialized).toBe(false);
  });

  test('a friends save in flight when the wipe starts does not bring its key back', async () => {
    seed(WIPED);
    const { adding } = await startAdding();
    await wipeAllLocalData();
    mockEnvoiLookup.resolve?.({ name: 'carol', address: ADDRESS });
    await adding.catch(() => undefined);
    expect(mockPlain.has('@friends/list')).toBe(false);
    expect(useFriendsStore.getState().friends).toEqual([]);
  });

  test('a friends load that starts during the wipe installs nothing, and a write begun after the wipe persists', async () => {
    seed(WIPED);
    let release: (() => void) | undefined;
    const unregister = registerWipeReset(
      'probe-hold',
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    let wiping: Promise<void> | undefined;
    try {
      wiping = wipeAllLocalData();
      for (let i = 0; i < 1000 && !release; i++) await Promise.resolve();
      expect(release).toBeDefined();
      // The resets ran; the sweep has not, so the old list is still stored.
      expect(mockPlain.has('@friends/list')).toBe(true);
      await useFriendsStore.getState().initialize();
      expect(useFriendsStore.getState().friends).toEqual([]);
      expect(useFriendsStore.getState().isLoading).toBe(false);
      release?.();
      await wiping;
    } finally {
      release?.();
      await wiping?.catch(() => undefined);
      unregister();
    }
    expect(mockPlain.has('@friends/list')).toBe(false);

    const { adding } = await startAdding();
    mockEnvoiLookup.resolve?.({ name: 'carol', address: ADDRESS });
    await adding;
    expect(mockPlain.get('@friends/list')).toContain('carol');
    expect(useFriendsStore.getState().friends).toHaveLength(1);
  });

  test('a local purge that fails is unresolved, by name', async () => {
    const unregister = registerWipeReset('probe-purge', () =>
      Promise.reject(new Error('purge failed'))
    );
    try {
      await expect(wipeAllLocalData()).rejects.toMatchObject({
        name: 'WipeIncompleteError',
        keys: expect.arrayContaining(['memory:probe-purge']),
      });
    } finally {
      unregister();
    }
  });

  test('a local purge that never settles is bounded and unresolved', async () => {
    jest.useFakeTimers();
    const unregister = registerWipeReset(
      'probe-hang',
      () => new Promise<void>(() => {})
    );
    try {
      const outcome = wipeAllLocalData().then(
        () => undefined,
        (e: unknown) => e
      );
      await jest.advanceTimersByTimeAsync(6000);
      expect(await outcome).toMatchObject({
        name: 'WipeIncompleteError',
        keys: expect.arrayContaining(['memory:probe-hang']),
      });
    } finally {
      unregister();
      jest.useRealTimers();
    }
  });
});

describe('the notifications reset', () => {
  // The real notifications service and a wipe from one module registry, so
  // its reset is registered on the gate this wipe runs.
  const loadWipeWithNotifications = () => {
    let loaded:
      | {
          wipe: typeof import('../index');
          gate: typeof import('../gate');
          service: typeof import('@/services/notifications').notificationService;
        }
      | undefined;
    jest.isolateModules(() => {
      const {
        notificationService: service,
      } = require('@/services/notifications');
      loaded = { service, wipe: require('../index'), gate: require('../gate') };
    });
    return loaded!;
  };

  beforeEach(() => {
    mockDismissAll.mockReset();
    mockDismissAll.mockImplementation(async () => {});
    mockSetBadgeCount.mockReset();
    mockSetBadgeCount.mockImplementation(async () => true);
  });

  test('a wipe dismisses the delivered notifications and clears the badge', async () => {
    seed(WIPED);
    const { wipe } = loadWipeWithNotifications();
    await wipe.wipeAllLocalData();
    expect(mockDismissAll).toHaveBeenCalledTimes(1);
    expect(mockSetBadgeCount).toHaveBeenCalledWith(0);
    expect(remainingKeys().filter((key) => key in WIPED)).toEqual([]);
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);
  });

  test('the push unsubscribe marker survives the sweep, and the wipe is complete', async () => {
    seed(WIPED);
    const { wipe } = loadWipeWithNotifications();
    await expect(wipe.wipeAllLocalData()).resolves.toBeUndefined();
    expect(mockPlain.get('voi_push_unsubscribe_pending')).toBe('1');
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);
  });

  test('a wipe runs it even when nothing had loaded the notifications service', async () => {
    seed(WIPED);
    const { wipe, gate } = loadWipeWithNotifications();
    // Release builds load a module on first use; signer mode never uses this
    // one. Here its import already registered the reset, so take that away.
    gate.registerWipeReset('notifications', () => {})();
    await expect(wipe.wipeAllLocalData()).resolves.toBeUndefined();
    expect(mockPlain.get('voi_push_unsubscribe_pending')).toBe('1');
    expect(mockDismissAll).toHaveBeenCalledTimes(1);
    expect(mockSetBadgeCount).toHaveBeenCalledWith(0);
  });

  test('a notifications service that cannot load is reported, and everything is still erased', async () => {
    seed(WIPED);
    const { wipe, service } = loadWipeWithNotifications();
    jest.spyOn(service, 'registerForWipe').mockImplementation(() => {
      throw new Error('module failed');
    });
    await expect(wipe.wipeAllLocalData()).rejects.toMatchObject({
      name: 'WipeIncompleteError',
      keys: ['memory:notifications'],
    });
    expect(service.registerForWipe).toHaveBeenCalledTimes(1);
    expect(remainingKeys().filter((key) => key in WIPED)).toEqual([]);
  });

  test.each([
    ['dismissing the delivered notifications', () => mockDismissAll],
    ['clearing the badge', () => mockSetBadgeCount],
  ] as const)(
    'a failure %s is reported as memory:notifications, and the other resets and steps still run',
    async (_what, failing) => {
      seed(WIPED);
      (failing() as jest.Mock).mockImplementationOnce(async () => {
        throw new Error('native call failed');
      });
      const { wipe, gate } = loadWipeWithNotifications();
      const probe = jest.fn();
      gate.registerWipeReset('probe', probe);
      await expect(wipe.wipeAllLocalData()).rejects.toMatchObject({
        name: 'WipeIncompleteError',
        keys: ['memory:notifications'],
      });
      expect(probe).toHaveBeenCalledTimes(1);
      expect(mockDismissAll).toHaveBeenCalledTimes(1);
      expect(mockSetBadgeCount).toHaveBeenCalledWith(0);
      // The rest of the wipe ran; the request stays for the retry.
      expect(remainingKeys().filter((key) => key in WIPED)).toEqual([]);
      expect(mockPlain.get('voi_wipe_intent')).toBe('1');
    }
  );

  test('a dismiss that never settles is bounded and reported as memory:notifications', async () => {
    jest.useFakeTimers();
    try {
      mockDismissAll.mockImplementationOnce(() => new Promise<void>(() => {}));
      const { wipe } = loadWipeWithNotifications();
      const outcome = wipe.wipeAllLocalData().then(
        () => undefined,
        (e: unknown) => e
      );
      await jest.advanceTimersByTimeAsync(6000);
      expect(await outcome).toMatchObject({
        name: 'WipeIncompleteError',
        keys: ['memory:notifications'],
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('backup files in the app cache', () => {
  const BACKUPS = `${MOCK_CACHE}/backups`;
  const PICKER = `${MOCK_CACHE}/DocumentPicker`;
  const seedBackupFiles = () => {
    mockDirs.add(BACKUPS);
    mockDirs.add(PICKER);
    mockFiles.add(`${BACKUPS}/voi-wallet-backup-2026-11-27.voibackup`);
    mockFiles.add(`${PICKER}/0f8e7d6c.voibackup`);
  };
  const failure = async () =>
    wipeAllLocalData().then(
      () => undefined,
      (e: unknown) => e
    );

  test('a written backup and a picked copy are deleted, and other cache files stay', async () => {
    seedBackupFiles();
    mockFiles.add(`${MOCK_CACHE}/stray.voibackup`);
    mockFiles.add(`${MOCK_CACHE}/image.png`);
    await wipeAllLocalData();
    expect(mockDirs.has(BACKUPS)).toBe(false);
    expect(mockDirs.has(PICKER)).toBe(false);
    expect([...mockFiles]).toEqual([`${MOCK_CACHE}/image.png`]);
  });

  test('missing backup directories are fine: the wipe completes', async () => {
    seed(WIPED);
    await expect(wipeAllLocalData()).resolves.toBeUndefined();
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);
  });

  test('a directory delete that throws makes the wipe incomplete, named by step only', async () => {
    seedBackupFiles();
    mockDeleteFailures = new Set([BACKUPS]);
    const error = await failure();
    expect(error).toBeInstanceOf(WipeIncompleteError);
    const keys = (error as WipeIncompleteError).keys;
    expect(keys).toContain('file:backups');
    expect(keys).not.toContain('file:picker-cache');
    const text = `${keys.join(' ')} ${(error as Error).message}`;
    expect(text).not.toContain('voibackup');
    expect(text).not.toContain('file:///');
    expect(mockPlain.get('voi_wipe_intent')).toBe('1');
    // The other directory is still deleted.
    expect(mockDirs.has(PICKER)).toBe(false);
  });

  test('a directory delete that never settles is bounded and unresolved', async () => {
    seedBackupFiles();
    mockDeleteHangs = new Set([PICKER]);
    jest.useFakeTimers();
    try {
      const outcome = failure();
      await jest.advanceTimersByTimeAsync(6000);
      expect(await outcome).toMatchObject({
        name: 'WipeIncompleteError',
        keys: expect.arrayContaining(['file:picker-cache']),
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test('a directory still present after its delete is unresolved', async () => {
    seedBackupFiles();
    mockDeleteIgnored = new Set([BACKUPS]);
    expect(await failure()).toMatchObject({
      name: 'WipeIncompleteError',
      keys: expect.arrayContaining(['file:backups']),
    });
  });

  test('a backup file left in the cache itself that cannot be deleted is unresolved', async () => {
    const stray = `${MOCK_CACHE}/stray.voibackup`;
    mockFiles.add(stray);
    mockDeleteFailures = new Set([stray]);
    const error = await failure();
    expect(error).toMatchObject({
      name: 'WipeIncompleteError',
      keys: expect.arrayContaining(['file:cache-backups']),
    });
    expect((error as WipeIncompleteError).keys.join(' ')).not.toContain(
      'stray'
    );
  });
});

describe('document-picker Inboxes in tmp', () => {
  const TMP = 'file:///container/tmp';
  const INBOX = `${TMP}/com.example.wallet-Inbox`;
  let os: ReturnType<typeof jest.replaceProperty>;

  afterEach(() => {
    os.restore();
  });

  const seedInbox = (filename = 'backup.voibackup') => {
    mockDirs.add(TMP);
    mockDirs.add(INBOX);
    mockFiles.add(`${INBOX}/${filename}`);
  };

  test('iOS removes the Inbox and its backup while preserving other tmp files', async () => {
    os = jest.replaceProperty(Platform, 'OS', 'ios');
    seedInbox();
    mockDirs.add(`${TMP}/other`);
    mockFiles.add(`${TMP}/other/keep.txt`);

    await expect(wipeAllLocalData()).resolves.toBeUndefined();

    expect(mockDirs.has(INBOX)).toBe(false);
    expect(mockFiles.has(`${INBOX}/backup.voibackup`)).toBe(false);
    expect(mockDirs.has(TMP)).toBe(true);
    expect(mockDirs.has(`${TMP}/other`)).toBe(true);
    expect(mockFiles.has(`${TMP}/other/keep.txt`)).toBe(true);
  });

  test('iOS removes the whole Inbox even when the picked file has another extension', async () => {
    os = jest.replaceProperty(Platform, 'OS', 'ios');
    seedInbox('wallet backup.txt');

    await expect(wipeAllLocalData()).resolves.toBeUndefined();

    expect(mockDirs.has(INBOX)).toBe(false);
    expect(mockFiles.has(`${INBOX}/wallet backup.txt`)).toBe(false);
  });

  test.each(['throws', 'is ignored'] as const)(
    'iOS reports only the step name when the Inbox delete %s',
    async (mode) => {
      os = jest.replaceProperty(Platform, 'OS', 'ios');
      seedInbox();
      if (mode === 'throws') mockDeleteFailures.add(INBOX);
      else mockDeleteIgnored.add(INBOX);

      const error = await wipeAllLocalData().then(
        () => undefined,
        (e: unknown) => e
      );

      expect(error).toBeInstanceOf(WipeIncompleteError);
      const keys = (error as WipeIncompleteError).keys;
      expect(keys).toEqual(['file:picker-inbox']);
      expect(keys.join(' ')).not.toContain('file:///');
      expect(keys.join(' ')).not.toContain('com.example.wallet-Inbox');
      expect(keys.join(' ')).not.toContain('backup.voibackup');
      expect(mockDirs.has(INBOX)).toBe(true);
      expect(mockFiles.has(`${INBOX}/backup.voibackup`)).toBe(true);
    }
  );

  test('iOS completes without reporting an Inbox failure when tmp is absent', async () => {
    os = jest.replaceProperty(Platform, 'OS', 'ios');
    expect(mockDirs.has(TMP)).toBe(false);

    await expect(wipeAllLocalData()).resolves.toBeUndefined();
  });

  test('Android completes without reporting an Inbox failure and leaves the tree untouched', async () => {
    os = jest.replaceProperty(Platform, 'OS', 'android');
    seedInbox();

    await expect(wipeAllLocalData()).resolves.toBeUndefined();

    expect(mockDirs.has(TMP)).toBe(true);
    expect(mockDirs.has(INBOX)).toBe(true);
    expect(mockFiles.has(`${INBOX}/backup.voibackup`)).toBe(true);
    expect(mockEvents).not.toContain(`fs-delete:${INBOX}`);
  });
});

describe('library caches (TASK-597)', () => {
  test('web data is cleared only after the mounted WebView unmounts', async () => {
    const view = await render(
      React.createElement(ThemedWebView, {
        source: { uri: 'https://dapp.test' },
      })
    );
    expect(view.getByTestId('webview')).toBeTruthy();
    let wiping: Promise<void> | undefined;
    await act(async () => {
      wiping = wipeAllLocalData();
    });
    await wiping;
    expect(
      mockEvents.filter(
        (event) =>
          event.startsWith('webview-') || event === 'cache-call:web-data'
      )
    ).toEqual(['webview-mount', 'webview-unmount', 'cache-call:web-data']);
    expect(view.queryByTestId('webview')).toBeNull();
  });

  const BACKUPS = `${MOCK_CACHE}/backups`;
  const PICKER = `${MOCK_CACHE}/DocumentPicker`;
  const CACHE_CALLS = [
    'cache-call:image-disk',
    'cache-call:image-memory',
    'cache-call:image-colors',
    'cache-call:web-data',
    'cache-call:http',
  ];
  const seedEverything = () => {
    seed(KEPT);
    seed(WIPED);
    mockSecure.set('voi_wc_v1_session_key', 'k');
    mockDirs.add(BACKUPS);
    mockDirs.add(PICKER);
    mockFiles.add(`${BACKUPS}/voi-wallet-backup-2026-11-27.voibackup`);
    mockFiles.add(`${PICKER}/0f8e7d6c.voibackup`);
  };
  // Every key, file and storage delete is done.
  const expectKeysAndStorageErased = () => {
    expect(mockSecure.has('voi_wc_v1_session_key')).toBe(false);
    expect(mockDirs.has(BACKUPS)).toBe(false);
    expect(mockDirs.has(PICKER)).toBe(false);
    expect(remainingKeys().filter((key) => key in WIPED)).toEqual([]);
  };
  const failure = async () =>
    wipeAllLocalData().then(
      () => undefined,
      (e: unknown) => e
    );

  test('a complete wipe clears the image caches, the colour cache, the web data and the HTTP cache, and resolves', async () => {
    seedEverything();
    await expect(wipeAllLocalData()).resolves.toBeUndefined();
    for (const call of CACHE_CALLS) expect(mockEvents).toContain(call);
    expectKeysAndStorageErased();
  });

  test('the caches are cleared only after every key, file and storage step', async () => {
    seedEverything();
    const clearAll = AccountSecureStorage.clearAll.bind(AccountSecureStorage);
    const spy = jest
      .spyOn(AccountSecureStorage, 'clearAll')
      .mockImplementation(async () => {
        await clearAll();
        mockEvents.push('clear-all-done');
      });
    try {
      await wipeAllLocalData();
    } finally {
      spy.mockRestore();
    }
    const firstCacheCall = mockEvents.findIndex((e) =>
      e.startsWith('cache-call:')
    );
    expect(firstCacheCall).toBeGreaterThan(0);
    const steps = [
      'clear-all-done',
      'clear-all-wallets',
      'secure-delete:voi_wallet_metadata',
      `fs-delete:${BACKUPS}`,
      `fs-delete:${PICKER}`,
      'secure-delete:voi_wc_v1_session_key',
      'multi-remove',
    ];
    for (const step of steps) {
      const at = mockEvents.lastIndexOf(step);
      expect([step, at >= 0]).toEqual([step, true]);
      expect([step, at < firstCacheCall]).toEqual([step, true]);
    }
  });

  test('a native member that never settles is bounded: every delete is done, only that member is unresolved, and the wipe record and request are cleared', async () => {
    seedEverything();
    mockWebDataHangs = true;
    const endWipe = jest.spyOn(AccountSecureStorage, 'endWipe');
    jest.useFakeTimers();
    try {
      const outcome = failure();
      await jest.advanceTimersByTimeAsync(6000);
      const error = await outcome;
      expect(error).toBeInstanceOf(WipeCachesIncompleteError);
      expect((error as WipeIncompleteError).keys).toEqual(['cache:web-data']);
      // Every key step is confirmed, so the wipe itself is finished: the next
      // launch must not resume it.
      expect(endWipe).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      endWipe.mockRestore();
    }
    expectKeysAndStorageErased();
    // The other members still ran.
    for (const call of CACHE_CALLS) expect(mockEvents).toContain(call);
    expect(mockEvents).toContain('remove:voi_wipe_secure_leftovers');
    expect(mockPlain.has('voi_wipe_secure_leftovers')).toBe(false);
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);
  });

  test.each([
    [
      'a key the storage sweep leaves',
      () => mockStickyKeys.add('some_unknown_key'),
      'some_unknown_key',
    ],
    [
      'a secure item whose delete fails',
      () => mockSecureDeleteFailures.add('voi_wc_v1_session_key'),
      'voi_wc_v1_session_key',
    ],
  ])(
    'a cache failure alongside %s keeps the wipe record and request and does not end the wipe',
    async (_what, fail, name) => {
      seedEverything();
      fail();
      mockImageCacheResults = { disk: false, memory: true };
      const endWipe = jest.spyOn(AccountSecureStorage, 'endWipe');
      try {
        const error = await failure();
        expect(error).toBeInstanceOf(WipeIncompleteError);
        expect(error).not.toBeInstanceOf(WipeCachesIncompleteError);
        expect((error as WipeIncompleteError).keys).toEqual(
          expect.arrayContaining(['cache:images', name])
        );
        expect(endWipe).not.toHaveBeenCalled();
      } finally {
        endWipe.mockRestore();
      }
      expect(mockEvents).not.toContain('remove:voi_wipe_secure_leftovers');
      expect(mockEvents).not.toContain('remove:voi_wipe_intent');
      expect(mockPlain.get('voi_wipe_intent')).toBe('1');
    }
  );

  test('a storage key left by the sweep whose name starts with cache: is a storage failure, not a cache-only result', async () => {
    seedEverything();
    // Libraries name their own keys; the sweep reports leftovers by raw name.
    seed({ 'cache:collide': 'x' });
    mockStickyKeys.add('cache:collide');
    const endWipe = jest.spyOn(AccountSecureStorage, 'endWipe');
    try {
      const error = await failure();
      expect(error).toBeInstanceOf(WipeIncompleteError);
      expect(error).not.toBeInstanceOf(WipeCachesIncompleteError);
      expect((error as WipeIncompleteError).keys).toEqual(['cache:collide']);
      expect(endWipe).not.toHaveBeenCalled();
    } finally {
      endWipe.mockRestore();
    }
    // Every cache cleared; the record and the request stay for the retry.
    for (const call of CACHE_CALLS) expect(mockEvents).toContain(call);
    expect(mockEvents).not.toContain('remove:voi_wipe_secure_leftovers');
    expect(mockEvents).not.toContain('remove:voi_wipe_intent');
    expect(mockPlain.get('voi_wipe_intent')).toBe('1');
  });

  test.each([
    ['the disk cache', { disk: false, memory: true }],
    ['the memory cache', { disk: true, memory: false }],
  ])(
    'an image cache clear of %s that resolves false is unresolved as cache:images only',
    async (_what, results) => {
      seedEverything();
      mockImageCacheResults = results;
      const error = await failure();
      expect(error).toBeInstanceOf(WipeCachesIncompleteError);
      expect((error as WipeIncompleteError).keys).toEqual(['cache:images']);
      expectKeysAndStorageErased();
    }
  );

  test('without the native module, the web data and HTTP cache are unresolved', async () => {
    seedEverything();
    mockNativeUnavailable = true;
    const error = await failure();
    expect(error).toBeInstanceOf(WipeCachesIncompleteError);
    expect([...(error as WipeIncompleteError).keys].sort()).toEqual([
      'cache:http',
      'cache:web-data',
    ]);
    expectKeysAndStorageErased();
  });

  test('on web there are no native or expo-image calls and no cache names; the colour cache is still cleared', async () => {
    seed(KEPT);
    seed(WIPED);
    const os = jest.replaceProperty(Platform, 'OS', 'web');
    try {
      await expect(wipeAllLocalData()).resolves.toBeUndefined();
    } finally {
      os.restore();
    }
    expect(mockEvents).toContain('cache-call:image-colors');
    expect(mockEvents).not.toContain('cache-call:image-disk');
    expect(mockEvents).not.toContain('cache-call:image-memory');
    expect(mockEvents).not.toContain('cache-call:web-data');
    expect(mockEvents).not.toContain('cache-call:http');
  });

  test('a complete wipe clears the leftover record and the request after the caches; so does a wipe whose only failure is a cache', async () => {
    seedEverything();
    await wipeAllLocalData();
    const lastCacheCall = Math.max(
      ...CACHE_CALLS.map((call) => mockEvents.lastIndexOf(call))
    );
    expect(
      mockEvents.indexOf('remove:voi_wipe_secure_leftovers')
    ).toBeGreaterThan(lastCacheCall);
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);

    mockEvents.length = 0;
    seedEverything();
    mockImageCacheResults = { disk: false, memory: true };
    const error = await failure();
    expect(error).toBeInstanceOf(WipeCachesIncompleteError);
    expect((error as WipeIncompleteError).keys).toEqual(['cache:images']);
    expect(mockEvents).toContain('remove:voi_wipe_secure_leftovers');
    expect(mockEvents).toContain('remove:voi_wipe_intent');
    expect(mockPlain.has('voi_wipe_intent')).toBe(false);

    // A failure outside the caches keeps both for the retry.
    mockEvents.length = 0;
    seedEverything();
    mockStickyKeys.add('some_unknown_key');
    expect(await failure()).toBeInstanceOf(WipeIncompleteError);
    expect(mockEvents).not.toContain('remove:voi_wipe_secure_leftovers');
    expect(mockEvents).not.toContain('remove:voi_wipe_intent');
    expect(mockPlain.get('voi_wipe_intent')).toBe('1');
  });

  // React Native's Image on Android fetches through Fresco, whose default disk
  // cache is the image_cache directory in the app cache. expo-image never
  // clears it, so the wipe deletes the directory itself (Android only).
  describe('Fresco disk cache (Android)', () => {
    const FRESCO = `${MOCK_CACHE}/image_cache`;
    let os: ReturnType<typeof jest.replaceProperty>;

    afterEach(() => {
      os.restore();
    });

    const seedFresco = () => {
      mockDirs.add(FRESCO);
      mockDirs.add(`${FRESCO}/v2.ols100.1`);
      mockDirs.add(`${FRESCO}/v2.ols100.1/42`);
      mockFiles.add(`${FRESCO}/v2.ols100.1/42/abc.cnt`);
    };
    const underFresco = () => [
      ...[...mockDirs].filter((d) => d.startsWith(`${FRESCO}/`)),
      ...[...mockFiles].filter((f) => f.startsWith(`${FRESCO}/`)),
    ];

    test('android: the Fresco directory and its contents are deleted and the wipe resolves', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'android');
      seedEverything();
      seedFresco();
      await expect(wipeAllLocalData()).resolves.toBeUndefined();
      expect(mockDirs.has(FRESCO)).toBe(false);
      expect(underFresco()).toEqual([]);
      expect(mockEvents).toContain(`fs-delete:${FRESCO}`);
      for (const call of CACHE_CALLS) expect(mockEvents).toContain(call);
      expectKeysAndStorageErased();
    });

    test('android: a Fresco directory delete that throws is reported as cache:images only', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'android');
      seedEverything();
      seedFresco();
      mockDeleteFailures.add(FRESCO);
      const error = await failure();
      expect(error).toBeInstanceOf(WipeCachesIncompleteError);
      expect((error as WipeIncompleteError).keys).toEqual(['cache:images']);
      expect((error as WipeIncompleteError).keys.join(' ')).not.toContain(
        'image_cache'
      );
      expectKeysAndStorageErased();
      for (const call of CACHE_CALLS) expect(mockEvents).toContain(call);
    });

    test('android: a Fresco directory delete that is ignored (directory remains) is reported as cache:images only', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'android');
      seedEverything();
      seedFresco();
      mockDeleteIgnored.add(FRESCO);
      const error = await failure();
      expect(error).toBeInstanceOf(WipeCachesIncompleteError);
      expect((error as WipeIncompleteError).keys).toEqual(['cache:images']);
      expect(mockDirs.has(FRESCO)).toBe(true);
      expectKeysAndStorageErased();
      for (const call of CACHE_CALLS) expect(mockEvents).toContain(call);
    });

    test('android: a Fresco delete that never settles is bounded to cache:images, and the other caches still run', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'android');
      seedEverything();
      seedFresco();
      mockDeleteHangs.add(FRESCO);
      const endWipe = jest.spyOn(AccountSecureStorage, 'endWipe');
      jest.useFakeTimers();
      try {
        const outcome = failure();
        await jest.advanceTimersByTimeAsync(6000);
        const error = await outcome;
        expect(error).toBeInstanceOf(WipeCachesIncompleteError);
        expect((error as WipeIncompleteError).keys).toEqual(['cache:images']);
        expect(endWipe).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
        endWipe.mockRestore();
      }
      expectKeysAndStorageErased();
      for (const call of CACHE_CALLS) expect(mockEvents).toContain(call);
    });

    test('android: an expo-image failure with a Fresco delete that works reports cache:images and still deletes the directory', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'android');
      seedEverything();
      seedFresco();
      mockImageCacheResults = { disk: false, memory: true };
      const error = await failure();
      expect(error).toBeInstanceOf(WipeCachesIncompleteError);
      expect((error as WipeIncompleteError).keys).toEqual(['cache:images']);
      expect(mockDirs.has(FRESCO)).toBe(false);
      expect(underFresco()).toEqual([]);
    });

    test('android: a Fresco failure and a key failure fold into one WipeIncompleteError naming both', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'android');
      seedEverything();
      seedFresco();
      mockDeleteFailures.add(FRESCO);
      mockStickyKeys.add('some_unknown_key');
      const endWipe = jest.spyOn(AccountSecureStorage, 'endWipe');
      try {
        const error = await failure();
        expect(error).toBeInstanceOf(WipeIncompleteError);
        expect(error).not.toBeInstanceOf(WipeCachesIncompleteError);
        expect((error as WipeIncompleteError).keys).toEqual(
          expect.arrayContaining(['cache:images', 'some_unknown_key'])
        );
        expect(endWipe).not.toHaveBeenCalled();
      } finally {
        endWipe.mockRestore();
      }
      expect(mockPlain.get('voi_wipe_intent')).toBe('1');
    });

    test('android: no image_cache directory present resolves and calls no delete on it', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'android');
      seedEverything();
      expect(mockDirs.has(FRESCO)).toBe(false);
      await expect(wipeAllLocalData()).resolves.toBeUndefined();
      expect(mockEvents).not.toContain(`fs-delete:${FRESCO}`);
      expect(mockDirs.has(FRESCO)).toBe(false);
    });

    test('ios: an image_cache directory in the app cache is never deleted', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'ios');
      seedEverything();
      seedFresco();
      await expect(wipeAllLocalData()).resolves.toBeUndefined();
      expect(mockDirs.has(FRESCO)).toBe(true);
      expect(mockFiles.has(`${FRESCO}/v2.ols100.1/42/abc.cnt`)).toBe(true);
      expect(mockEvents).not.toContain(`fs-delete:${FRESCO}`);
    });

    test('web: no image_cache delete and no file-system call', async () => {
      os = jest.replaceProperty(Platform, 'OS', 'web');
      seed(KEPT);
      seed(WIPED);
      seedFresco();
      await expect(wipeAllLocalData()).resolves.toBeUndefined();
      expect(mockDirs.has(FRESCO)).toBe(true);
      expect(mockEvents.filter((e) => e.startsWith('fs-delete:'))).toEqual([]);
    });
  });
});
