// The wipe can derive secure names from storage keys without opening a cache.
export const THREADS_PREFIX = '@messages/';
/** Rows of saved history: `<address>/<number>`, and a few others beside them. */
export const THREAD_ROWS_PREFIX = '@messages/rows/';
export const THREAD_KEY_MARKER_PREFIX = '@messages/key/';
export const THREAD_KEY_PREFIX = 'voi_messages_key_';

export const threadKeyName = (address: string) => THREAD_KEY_PREFIX + address;
/** The single row that older versions saved the whole history in. */
export const getStorageKey = (address: string) => THREADS_PREFIX + address;
export const threadRowsPrefix = (address: string) =>
  THREAD_ROWS_PREFIX + address + '/';
export const getHiddenStorageKey = (address: string) =>
  `@messages/hidden/${address}`;
export const getSyncStorageKey = (address: string) =>
  `@messages/sync/${address}`;
export const getCommittedIdStorageKey = (address: string) =>
  `@messages/committedid/${address}`;

/** What an account has besides its rows and its key marker. */
export function threadStorageKeys(address: string) {
  return [
    getStorageKey(address),
    getSyncStorageKey(address),
    getCommittedIdStorageKey(address),
  ];
}
