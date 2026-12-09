/**
 * Saved custom networks. The list is in general storage with no token text
 * (only whether a token is set); the node tokens are one secure record, keyed
 * by network id, which a wipe deletes by name. Loading never throws: a corrupt
 * entry is skipped, a newer format loads nothing (and saving is refused), an
 * unreadable token record still loads the list, and a list that can't be read
 * leaves the load state `failed` (saving is refused until a restart). Each
 * read is bounded: one that doesn't answer counts as unreadable. Each write of
 * the token record is bounded too: one that doesn't answer fails the save.
 */
import { Buffer } from 'buffer';
import { secureStorage, storage } from '@/platform';
import type { NetworkConfiguration, NetworkId } from '@/types/network';
import { errorKind } from '@/utils/logRedaction';
import { withTimeout } from '@/utils/withTimeout';
import { WRITE_TIMEOUT_MS } from '@/services/secure/boundedWrites';
import {
  registerWipeReset,
  wipeEpoch,
  wipedSince,
  wipeWindowClosed,
} from '@/services/wipe/gate';
import {
  buildCustomNetworkConfig,
  customLabelProblem,
  customNetworkId,
  findNetworkConfig,
  isCanonicalGenesisHash,
  normalizeNodeUrl,
  setCustomNetworks,
  validateCustomNetworks,
  type CustomNetworkEntry,
} from './config';
import {
  setAllCustomNetworkTokens,
  type CustomNetworkTokens,
} from './customNetworkTokens';
import { NodeCheckError } from './nodeIdentity';

export const CUSTOM_NETWORKS_STORAGE_KEY = '@voi_wallet_custom_networks';
export const CUSTOM_NETWORK_TOKENS_KEY = 'voi_custom_network_tokens';
const STORAGE_VERSION = 1;
/** Each storage read of a load; a hung one counts as a failed read. */
export const CUSTOM_NETWORKS_READ_TIMEOUT_MS = 5_000;
/** Each secure write of the token record; a hung one fails the save. */
export const CUSTOM_NETWORKS_WRITE_TIMEOUT_MS = WRITE_TIMEOUT_MS;
/** How long an add, edit or delete waits for the saved list to load. */
export const CUSTOM_NETWORKS_MANAGE_WAIT_MS = 6_000;
/** SecureStore refuses a value over 2048 bytes. */
const MAX_TOKEN_RECORD_BYTES = 2048;

export interface StoredCustomNetwork extends CustomNetworkEntry {
  algodTokenSet: boolean;
  indexerTokenSet: boolean;
}

export type TokenRecord = Record<string, CustomNetworkTokens>;

/** What the add and edit form submits. */
export interface CustomNetworkInput {
  name: string;
  nativeToken: string;
  algodUrl: string;
  algodToken: string;
  indexerUrl: string;
  indexerToken: string;
  genesisId: string;
  genesisHash: string;
  /** Edit only: drop the saved token instead of keeping it. */
  removeAlgodToken?: boolean;
  removeIndexerToken?: boolean;
}
export type CustomNetworkField = Exclude<
  keyof CustomNetworkInput,
  'removeAlgodToken' | 'removeIndexerToken'
>;
export type CustomNetworkFieldErrors = Partial<
  Record<CustomNetworkField, string>
>;

/** A form submission with field errors; nothing was checked or saved. */
export class CustomNetworkInputError extends Error {
  constructor(public readonly fields: CustomNetworkFieldErrors) {
    super(Object.values(fields)[0] ?? 'Check the form.');
    this.name = 'CustomNetworkInputError';
  }
}

const TOKEN_PATTERN = /^[\x21-\x7E]{0,128}$/;

/**
 * Field errors for a form submission, by field; empty when it is valid. In
 * edit the genesis fields are not checked (they are not editable) and the
 * entry's own label is not "taken".
 */
export function validateCustomNetworkInput(
  input: CustomNetworkInput,
  mode: 'add' | 'edit',
  editingId?: NetworkId
): CustomNetworkFieldErrors {
  const errors: CustomNetworkFieldErrors = {};
  const others = entries
    .filter((entry) => entry.id !== editingId)
    .map((entry) => entry.name);
  const label = customLabelProblem(input.name.trim(), others);
  if (label) errors.name = label;
  if (!/^[A-Z0-9]{1,8}$/.test(input.nativeToken))
    errors.nativeToken = 'Use 1 to 8 capital letters or digits.';
  for (const field of ['algodUrl', 'indexerUrl'] as const) {
    if (input[field].trim() === '') errors[field] = 'Enter the node address.';
    else if (normalizeNodeUrl(input[field].trim()) === null)
      errors[field] = 'Use an https:// address.';
  }
  for (const field of ['algodToken', 'indexerToken'] as const)
    if (!TOKEN_PATTERN.test(input[field]))
      errors[field] = 'Use up to 128 characters, with no spaces.';
  if (mode === 'add') {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(input.genesisId))
      errors.genesisId = 'Enter the genesis ID, for example mainnet-v1.0.';
    if (!isCanonicalGenesisHash(input.genesisHash))
      errors.genesisHash = 'Enter the 44-character base64 genesis hash.';
  }
  return errors;
}

/** The entry a valid form submission describes (genesis from `genesis`). */
export function entryFromInput(
  input: CustomNetworkInput,
  genesis: { genesisId: string; genesisHash: string }
): CustomNetworkEntry {
  return {
    id: customNetworkId(genesis.genesisHash),
    name: input.name.trim(),
    nativeToken: input.nativeToken,
    genesisId: genesis.genesisId,
    genesisHash: genesis.genesisHash,
    algodUrl: normalizeNodeUrl(input.algodUrl.trim())!,
    indexerUrl: normalizeNodeUrl(input.indexerUrl.trim())!,
  };
}

let entries: readonly StoredCustomNetwork[] = [];
let tokensUnreadable = false;
let storageLocked = false;

/**
 * pending until the first load installs; failed when the saved list couldn't
 * be read; wiped after a wipe, until the restart. Saving needs `loaded`.
 */
export type CustomNetworkLoadState = 'pending' | 'loaded' | 'failed' | 'wiped';
let loadState: CustomNetworkLoadState = 'pending';
let loadPromise: Promise<void> | null = null;
/** Moves on every install by a save: a load that read before it installs nothing. */
let generation = 0;
const loadStateListeners = new Set<() => void>();

type Turn = <T>(fn: () => Promise<T>) => Promise<T>;
let installTurn: Turn = (fn) => fn();
/**
 * The network store passes its switch queue here (it imports this module, so
 * this one can't import it): a load installs on its turn, never mid-switch or
 * mid-save.
 */
export function setCustomNetworkInstallTurn(turn: Turn): void {
  installTurn = turn;
}

export function getCustomNetworkLoadState(): CustomNetworkLoadState {
  return loadState;
}
export function subscribeCustomNetworkLoadState(
  listener: () => void
): () => void {
  loadStateListeners.add(listener);
  return () => loadStateListeners.delete(listener);
}
/**
 * Set the load state and whether the saved list is locked; the load-state
 * listeners hear a change to either.
 */
function setLoadState(
  next: CustomNetworkLoadState,
  locked = storageLocked
): void {
  if (loadState === next && storageLocked === locked) return;
  loadState = next;
  storageLocked = locked;
  loadStateListeners.forEach((listener) => listener());
}

/**
 * Why custom networks can't be managed in `state` (with the saved list
 * `locked`, from a newer version), or null when they can.
 */
export function customNetworkRefusal(
  state: CustomNetworkLoadState,
  locked = false
): string | null {
  if (state === 'failed')
    return "Saved networks couldn't be loaded. Restart the app and try again.";
  if (state === 'wiped') return 'Restart the app to manage custom networks.';
  if (locked) return 'Saved by a newer version of the app.';
  return null;
}

/**
 * Before an add, edit or delete: wait for the saved list to load (at most
 * CUSTOM_NETWORKS_MANAGE_WAIT_MS), then throw the refusal when it failed, is
 * still pending, or a wipe ran.
 */
export async function assertCustomNetworksManageable(): Promise<void> {
  if (loadState === 'pending') {
    try {
      await withTimeout(
        loadPromise ?? loadCustomNetworks(),
        CUSTOM_NETWORKS_MANAGE_WAIT_MS,
        () => new Error('custom networks load timed out')
      );
    } catch (error) {
      console.warn('[customNetworks] load not settled:', errorKind(error));
    }
  }
  const refusal = customNetworkRefusal(
    loadState === 'pending' ? 'failed' : loadState
  );
  if (refusal) throw new Error(refusal);
}

/**
 * After a save's write, when a wipe started since `epoch`: once the wipe ends,
 * delete the list and the token record the save may have written after the
 * sweep. True when it did (the save then installs nothing).
 */
export async function discardIfWiped(epoch: number): Promise<boolean> {
  if (!wipedSince(epoch)) return false;
  await wipeWindowClosed();
  const removals = [
    () => storage.removeItem(CUSTOM_NETWORKS_STORAGE_KEY),
    () =>
      boundedSecureWrite(secureStorage.deleteItem(CUSTOM_NETWORK_TOKENS_KEY)),
  ];
  for (const remove of removals) {
    try {
      await remove();
    } catch (error) {
      console.warn(
        '[customNetworks] removal after a wipe failed:',
        errorKind(error)
      );
    }
  }
  return true;
}

export function getStoredCustomNetworks(): readonly StoredCustomNetwork[] {
  return entries;
}
export function getStoredCustomNetwork(
  id: NetworkId
): StoredCustomNetwork | undefined {
  return entries.find((entry) => entry.id === id);
}
/** True when the saved list is from a newer app version: saving is refused. */
export function isCustomNetworkStorageLocked(): boolean {
  return storageLocked;
}

function configsOf(
  list: readonly StoredCustomNetwork[]
): NetworkConfiguration[] {
  return list.map((entry) =>
    buildCustomNetworkConfig({
      id: entry.id,
      name: entry.name,
      nativeToken: entry.nativeToken,
      genesisId: entry.genesisId,
      genesisHash: entry.genesisHash,
      algodUrl: entry.algodUrl,
      indexerUrl: entry.indexerUrl,
    })
  );
}

/**
 * Install a saved `list` and its tokens in memory. A config whose entry is
 * unchanged keeps its object, so its cached NetworkService survives; a changed
 * or removed one is replaced or dropped. Throws, installing nothing, when the
 * list is invalid. A load still reading then installs nothing.
 */
export function installCustomNetworks(
  list: readonly StoredCustomNetwork[],
  tokens: TokenRecord
): void {
  install(list, tokens);
  generation += 1;
}

function install(
  list: readonly StoredCustomNetwork[],
  tokens: TokenRecord
): void {
  const configs = configsOf(list).map((cfg) => {
    const current = findNetworkConfig(cfg.id);
    return current && JSON.stringify(current) === JSON.stringify(cfg)
      ? current
      : cfg;
  });
  setCustomNetworks(configs);
  entries = Object.freeze(list.map((entry) => Object.freeze({ ...entry })));
  setAllCustomNetworkTokens(tokens);
}

function isStoredEntry(value: unknown): value is StoredCustomNetwork {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    [
      'id',
      'name',
      'nativeToken',
      'genesisId',
      'genesisHash',
      'algodUrl',
      'indexerUrl',
    ].every((key) => typeof v[key] === 'string') &&
    typeof v.algodTokenSet === 'boolean' &&
    typeof v.indexerTokenSet === 'boolean'
  );
}

function pickEntry(v: StoredCustomNetwork): StoredCustomNetwork {
  return {
    id: v.id,
    name: v.name,
    nativeToken: v.nativeToken,
    genesisId: v.genesisId,
    genesisHash: v.genesisHash,
    algodUrl: v.algodUrl,
    indexerUrl: v.indexerUrl,
    algodTokenSet: v.algodTokenSet,
    indexerTokenSet: v.indexerTokenSet,
  };
}

/**
 * The saved list, entry by entry: each one that is invalid is skipped. Null
 * when the record is unreadable or malformed; `locked` when it is newer.
 */
function parseList(
  raw: string | null
): { list: StoredCustomNetwork[]; locked: boolean } | null {
  if (raw === null) return { list: [], locked: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.warn('[customNetworks] saved list is unreadable; none loaded');
    return null;
  }
  const record = parsed as { v?: unknown; networks?: unknown };
  if (
    !record ||
    typeof record !== 'object' ||
    !Array.isArray(record.networks)
  ) {
    console.warn('[customNetworks] saved list is malformed; none loaded');
    return null;
  }
  if (record.v !== STORAGE_VERSION) {
    console.warn('[customNetworks] saved list is from a newer version');
    return { list: [], locked: true };
  }
  const accepted: StoredCustomNetwork[] = [];
  for (const value of record.networks) {
    if (!isStoredEntry(value)) {
      console.warn('[customNetworks] skipped a malformed entry');
      continue;
    }
    const entry = pickEntry(value);
    try {
      validateCustomNetworks(configsOf([...accepted, entry]));
      accepted.push(entry);
    } catch {
      console.warn('[customNetworks] skipped an invalid entry');
    }
  }
  return { list: accepted, locked: false };
}

/** The token record from its raw secure value; ids with no token omitted. */
export function parseTokenRecord(raw: string | null): TokenRecord {
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  const out: TokenRecord = {};
  if (!parsed || typeof parsed !== 'object') return out;
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    const v = value as Partial<CustomNetworkTokens> | null;
    const algod = typeof v?.algod === 'string' ? v.algod : '';
    const indexer = typeof v?.indexer === 'string' ? v.indexer : '';
    if (algod || indexer) out[id] = { algod, indexer };
  }
  return out;
}

/** The raw secure record, for a fresh read or a rollback capture. May throw. */
export function readTokenRecordRaw(): Promise<string | null> {
  // Bounded for every caller: a hung keychain read must never hold the
  // switch queue, a save, or a load.
  return withTimeout(
    secureStorage.getItem(CUSTOM_NETWORK_TOKENS_KEY),
    CUSTOM_NETWORKS_READ_TIMEOUT_MS,
    () => new Error('custom network token read timed out')
  );
}

/** The follow-up of every timed-out token-record write still settling. */
let lateTokenWrite: Promise<void> | null = null;
const TIMED_OUT = Symbol('timed out');

/** Throws while a timed-out token-record write hasn't settled. */
export function assertNoLateTokenWrite(): void {
  if (lateTokenWrite)
    throw new Error(
      'Node tokens are still being saved. Try again in a moment.'
    );
}

/**
 * A secure write or delete of the token record, bounded so a hung keychain
 * never holds the switch queue: past the bound it throws, a fresh error each
 * time, with a sentence for the person. Plain bound, no unknown-write journal:
 * these are node API tokens, not wallet keys. A write that lands after the
 * bound is undone with `undo`, or deleted when a wipe started since, and
 * saves are refused until it settles.
 */
async function boundedSecureWrite(
  write: Promise<void>,
  undo?: () => Promise<void>
): Promise<void> {
  const epoch = wipeEpoch();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      write,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(
          () => resolve(TIMED_OUT),
          CUSTOM_NETWORKS_WRITE_TIMEOUT_MS
        );
      }),
    ]);
    if (outcome !== TIMED_OUT) return;
  } finally {
    clearTimeout(timer);
  }
  trackLateTokenWrite(settleLateTokenWrite(write, epoch, undo));
  throw new Error("Couldn't save node tokens. Try again.");
}

/** Hold `followUp` (and any earlier one) as the late write saves wait for. */
function trackLateTokenWrite(followUp: Promise<void>): void {
  const previous = lateTokenWrite;
  const tracked: Promise<void> = (
    previous
      ? Promise.all([previous, followUp]).then(() => undefined)
      : followUp
  ).finally(() => {
    if (lateTokenWrite === tracked) lateTokenWrite = null;
  });
  lateTokenWrite = tracked;
}

/** Once the wipe window closes, delete the token record. */
async function deleteTokenRecordAfterWipe(): Promise<void> {
  await wipeWindowClosed();
  await secureStorage.deleteItem(CUSTOM_NETWORK_TOKENS_KEY);
}

/** Once a timed-out write settles: undo it if it landed. Never rejects. */
async function settleLateTokenWrite(
  write: Promise<void>,
  epoch: number,
  undo?: () => Promise<void>
): Promise<void> {
  try {
    try {
      await write;
    } catch {
      return;
    }
    if (wipedSince(epoch)) {
      await deleteTokenRecordAfterWipe();
    } else if (undo) {
      await undo();
      if (wipedSince(epoch)) await deleteTokenRecordAfterWipe();
    }
  } catch (error) {
    console.warn(
      '[customNetworks] late token write follow-up failed:',
      errorKind(error)
    );
  }
}

/**
 * Write `record` keeping only ids in `keep`, dropping ids with no token, and
 * deleting the record when nothing is left. `previous` is the raw record read
 * before, put back if the write lands after its bound. Throws when it is too
 * long, or when the write doesn't answer within
 * CUSTOM_NETWORKS_WRITE_TIMEOUT_MS.
 */
export async function writeTokenRecord(
  record: TokenRecord,
  keep: readonly NetworkId[],
  previous: string | null
): Promise<TokenRecord> {
  const undo = () => restoreTokenRecordUnbounded(previous);
  const pruned: TokenRecord = {};
  for (const id of keep) {
    const tokens = record[id];
    if (tokens && (tokens.algod || tokens.indexer)) pruned[id] = tokens;
  }
  if (Object.keys(pruned).length === 0) {
    await boundedSecureWrite(
      secureStorage.deleteItem(CUSTOM_NETWORK_TOKENS_KEY),
      undo
    );
    return pruned;
  }
  const json = JSON.stringify(pruned);
  if (Buffer.byteLength(json, 'utf8') > MAX_TOKEN_RECORD_BYTES)
    throw new Error('These tokens are too long to store.');
  await boundedSecureWrite(
    secureStorage.setItem(CUSTOM_NETWORK_TOKENS_KEY, json),
    undo
  );
  return pruned;
}

/** restoreTokenRecord without the bound, for undoing a late write. */
async function restoreTokenRecordUnbounded(raw: string | null): Promise<void> {
  if (raw === null) {
    await secureStorage.deleteItem(CUSTOM_NETWORK_TOKENS_KEY);
    return;
  }
  await secureStorage.setItem(CUSTOM_NETWORK_TOKENS_KEY, raw);
}

/**
 * Put back a captured raw record (or remove it when there was none). Throws
 * when the write doesn't answer within CUSTOM_NETWORKS_WRITE_TIMEOUT_MS.
 */
export async function restoreTokenRecord(raw: string | null): Promise<void> {
  if (raw === null) {
    await boundedSecureWrite(
      secureStorage.deleteItem(CUSTOM_NETWORK_TOKENS_KEY)
    );
    return;
  }
  await boundedSecureWrite(
    secureStorage.setItem(CUSTOM_NETWORK_TOKENS_KEY, raw)
  );
}

export async function writeStoredList(
  list: readonly StoredCustomNetwork[]
): Promise<void> {
  await storage.setItem(
    CUSTOM_NETWORKS_STORAGE_KEY,
    JSON.stringify({ v: STORAGE_VERSION, networks: list })
  );
}

/**
 * Load the saved list and tokens and install them, on the install turn.
 * Never throws. A load that overlaps a wipe, or whose read began before a
 * save, installs nothing. A load that fails leaves an earlier one in place.
 */
export function loadCustomNetworks(): Promise<void> {
  const run = runLoad();
  loadPromise = run;
  return run;
}

async function runLoad(): Promise<void> {
  const epoch = wipeEpoch();
  const startedAt = generation;
  let loaded: {
    list: StoredCustomNetwork[];
    locked: boolean;
    tokens: TokenRecord;
    unreadable: boolean;
  } | null = null;
  const bounded = <T>(read: Promise<T>) =>
    withTimeout(
      read,
      CUSTOM_NETWORKS_READ_TIMEOUT_MS,
      () => new Error('custom networks read timed out')
    );
  try {
    const parsed = parseList(
      await bounded(storage.getItem(CUSTOM_NETWORKS_STORAGE_KEY))
    );
    if (parsed) {
      loaded = { ...parsed, tokens: {}, unreadable: false };
      if (
        parsed.list.some(
          (entry) => entry.algodTokenSet || entry.indexerTokenSet
        )
      ) {
        try {
          loaded.tokens = parseTokenRecord(await readTokenRecordRaw());
        } catch (error) {
          loaded.unreadable = true;
          console.warn(
            '[customNetworks] saved node tokens unreadable:',
            errorKind(error)
          );
        }
      }
    }
  } catch (error) {
    console.warn('[customNetworks] load failed:', errorKind(error));
  }
  try {
    await installTurn(async () => {
      if (wipedSince(epoch) || loadState === 'wiped') return;
      if (generation !== startedAt) return;
      if (loaded) {
        install(loaded.list, loaded.tokens);
        tokensUnreadable = loaded.unreadable;
        setLoadState('loaded', loaded.locked);
      } else if (loadState !== 'loaded') {
        setLoadState('failed');
      }
    });
  } catch (error) {
    console.warn('[customNetworks] load not installed:', errorKind(error));
    if (loadState === 'pending') setLoadState('failed');
  }
}

/**
 * Whether a network can be selected now: false only for a custom network that
 * needs a token which couldn't be read.
 */
export function customNetworkReady(id: NetworkId): boolean {
  const entry = getStoredCustomNetwork(id);
  if (!entry) return true;
  return !(tokensUnreadable && (entry.algodTokenSet || entry.indexerTokenSet));
}

/**
 * Before a custom network is used: when it needs a token that couldn't be
 * read at launch, read the record again. Throws
 * NodeCheckError('tokens-unreadable') when it still can't be read.
 */
export async function ensureCustomNetworkTokens(id: NetworkId): Promise<void> {
  if (customNetworkReady(id)) return;
  // The record may hold a failed save's tokens until its undo lands.
  if (lateTokenWrite) throw new NodeCheckError('tokens-unreadable');
  const epoch = wipeEpoch();
  let raw: string | null;
  try {
    raw = await readTokenRecordRaw();
  } catch (error) {
    console.warn(
      '[customNetworks] saved node tokens still unreadable:',
      errorKind(error)
    );
    throw new NodeCheckError('tokens-unreadable');
  }
  // A wipe cleared the tokens while this read ran: put none back.
  if (wipedSince(epoch)) return;
  setAllCustomNetworkTokens(parseTokenRecord(raw));
  tokensUnreadable = false;
}

/**
 * A wipe forgets the saved list held in memory and refuses saves until the
 * restart. The installed configs stay until then: an active one is in use.
 */
registerWipeReset('customNetworks', () => {
  entries = [];
  tokensUnreadable = false;
  setLoadState('wiped', false);
});

export function __resetCustomNetworksForTests(): void {
  entries = [];
  tokensUnreadable = false;
  storageLocked = false;
  loadState = 'pending';
  loadPromise = null;
  lateTokenWrite = null;
}

export function __lateTokenWriteForTests(): Promise<void> | null {
  return lateTokenWrite;
}
