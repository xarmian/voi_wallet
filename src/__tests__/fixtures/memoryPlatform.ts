/**
 * An in-memory `@/platform` storage pair for tests:
 * `jest.mock('@/platform', () => require('@/__tests__/fixtures/memoryPlatform').memoryPlatform)`.
 * Import `memoryStores` in the test to seed and inspect it.
 */
export const memoryStores = {
  plain: new Map<string, string>(),
  secure: new Map<string, string>(),
  /** When set, every secure read throws it. */
  secureReadError: null as Error | null,
  /** When set, every general-storage write throws it. */
  plainWriteError: null as Error | null,
  /** Every write and delete, in order: `plain-set:key`, `secure-delete:key`… */
  events: [] as string[],
  reset() {
    this.plain.clear();
    this.secure.clear();
    this.secureReadError = null;
    this.plainWriteError = null;
    this.events.length = 0;
  },
};

export const memoryPlatform = {
  storage: {
    getItem: jest.fn(
      async (key: string) => memoryStores.plain.get(key) ?? null
    ),
    setItem: jest.fn(async (key: string, value: string) => {
      if (memoryStores.plainWriteError) throw memoryStores.plainWriteError;
      memoryStores.events.push(`plain-set:${key}`);
      memoryStores.plain.set(key, value);
    }),
    removeItem: jest.fn(async (key: string) => {
      memoryStores.events.push(`plain-remove:${key}`);
      memoryStores.plain.delete(key);
    }),
  },
  secureStorage: {
    getItem: jest.fn(async (key: string) => {
      if (memoryStores.secureReadError) throw memoryStores.secureReadError;
      return memoryStores.secure.get(key) ?? null;
    }),
    setItem: jest.fn(async (key: string, value: string) => {
      memoryStores.events.push(`secure-set:${key}`);
      memoryStores.secure.set(key, value);
    }),
    deleteItem: jest.fn(async (key: string) => {
      memoryStores.events.push(`secure-delete:${key}`);
      memoryStores.secure.delete(key);
    }),
  },
  alert: { show: jest.fn() },
};
