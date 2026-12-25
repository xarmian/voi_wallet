// In-memory stand-ins for the two stores a v1 session is spread across, and for
// the connectivity signal, with hooks to hold or fail one step.

import type { ConnectivityState } from '@/platform/types';

export const rows = new Map<string, string>();
export const secure = new Map<string, string>();

type Step = (() => Promise<void>) | null;
/** Each hook runs once, before the next step of its kind. */
export const before: { rowWrite: Step; slotWrite: Step; keyList: Step } = {
  rowWrite: null,
  slotWrite: null,
  keyList: null,
};
export const state: { slotUnreadable: boolean; slotLog: string[] } = {
  slotUnreadable: false,
  slotLog: [],
};

const run = async (step: keyof typeof before) => {
  const hook = before[step];
  before[step] = null;
  await hook?.();
};

/**
 * Holds the next step: `reached` resolves there, `release` lets it go on, or
 * fail.
 */
export function hold(
  step: keyof typeof before,
  { fails = false } = {}
): {
  reached: Promise<void>;
  release: () => void;
} {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    before[step] = async () => {
      resolve();
      await held;
      if (fails) throw new Error('Storage is full');
    };
  });
  return { reached, release };
}

export const fail = (step: keyof typeof before): void => {
  before[step] = async () => {
    throw new Error('Storage is full');
  };
};

export const asyncStorage = {
  __esModule: true,
  default: {
    setItem: async (k: string, v: string) => {
      await run('rowWrite');
      rows.set(k, v);
    },
    getItem: async (k: string) => rows.get(k) ?? null,
    removeItem: async (k: string) => void rows.delete(k),
    getAllKeys: async () => {
      await run('keyList');
      return [...rows.keys()];
    },
    multiRemove: async (keys: string[]) =>
      void keys.forEach((k) => rows.delete(k)),
  },
};

let network: ((next: ConnectivityState) => void) | null = null;
/** Reports a connectivity state, as the platform does. */
export const report = (type: string, online = true): void =>
  network?.({ isConnected: online, isInternetReachable: online, type });

export const platform = {
  secureStorage: {
    setItem: async (k: string, v: string) => {
      await run('slotWrite');
      state.slotLog.push(v);
      secure.set(k, v);
      state.slotUnreadable = false;
    },
    getItem: async (k: string) => {
      if (state.slotUnreadable) throw new Error('Item is not readable');
      return secure.get(k) ?? null;
    },
    deleteItem: async (k: string) => {
      secure.delete(k);
      state.slotUnreadable = false;
    },
  },
  connectivity: {
    subscribe: (listener: (next: ConnectivityState) => void) => {
      network = listener;
      return () => {
        network = null;
      };
    },
  },
  isOffline: (next: ConnectivityState) => next.isInternetReachable === false,
};

export function resetStorage(): void {
  rows.clear();
  secure.clear();
  before.rowWrite = before.slotWrite = before.keyList = null;
  state.slotUnreadable = false;
  state.slotLog = [];
  network = null;
}
