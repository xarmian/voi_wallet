import { BackHandler, Linking } from 'react-native';
import { registerWipeReset } from '@/services/wipe/gate';
import type { RequestRef } from './requestCoordinator';
import type { QueueResult, QueueSnapshot } from './requestQueue';
import {
  isWalletConnectPairingUri,
  parseWalletConnectUri,
  wakeLinkSessionTopic,
} from './utils';

/**
 * The return to the dApp after a WalletConnect request ends. It is offered
 * only for a v2 request or proposal that came in through a link the OS
 * delivered, only when nothing else waits, and only on the person's tap.
 * Android moves the wallet to the back, which shows the app that sent the
 * link; iOS opens `<scheme>://` built from the dApp's redirect.native scheme
 * alone, never the dApp's full link.
 */

/** Schemes a dApp may never send the person to. */
export const DENIED_SCHEMES: ReadonlySet<string> = new Set([
  // The wallet's own schemes and the ones it handles.
  'wc',
  'voi',
  'algorand',
  'perawallet',
  'perawallet-wc',
  'web+algorand',
  'com.voinetwork.wallet',
  'com.voinetwork.wallet.dev',
  'exp+voi-wallet',
  'exp',
  'exps',
  // Web and system schemes.
  'http',
  'https',
  'javascript',
  'vbscript',
  'data',
  'file',
  'blob',
  'about',
  'content',
  'intent',
  'android-app',
  'filesystem',
  'ws',
  'wss',
  'ftp',
  'mailto',
  'tel',
  'telprompt',
  'sms',
  'facetime',
  'facetime-audio',
  'app-settings',
  'prefs',
  'shortcuts',
]);

const MAX_NATIVE_LENGTH = 512;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
const SCHEME_PREFIX = /^([A-Za-z][A-Za-z0-9+.-]{1,31}):\/\//;

/**
 * The lowercased scheme of a dApp's redirect.native, or null when it is not a
 * printable-ASCII `<scheme>://…` of at most 512 characters with a 2-32
 * character scheme the wallet allows.
 */
export function returnSchemeOf(native: unknown): string | null {
  if (typeof native !== 'string') return null;
  if (native.length > MAX_NATIVE_LENGTH || !PRINTABLE_ASCII.test(native)) {
    return null;
  }
  const match = SCHEME_PREFIX.exec(native);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  if (
    DENIED_SCHEMES.has(scheme) ||
    scheme.startsWith('itms') ||
    scheme.startsWith('x-apple')
  ) {
    return null;
  }
  return scheme;
}

// --- Link marks: which requests and pairings came in through an OS link ---

const MAX_MARKS = 64;
const MAX_TOPIC_LENGTH = 128;
const MAX_REQUEST_ID_LENGTH = 32;

/** Insertion-ordered keys, the oldest evicted past MAX_MARKS. */
class MarkSet {
  private readonly keys = new Set<string>();

  add(key: string): void {
    this.keys.delete(key);
    this.keys.add(key);
    while (this.keys.size > MAX_MARKS) {
      const oldest = this.keys.values().next().value;
      if (oldest === undefined) break;
      this.keys.delete(oldest);
    }
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }

  delete(key: string): void {
    this.keys.delete(key);
  }

  clear(): void {
    this.keys.clear();
  }
}

const isTopic = (topic: unknown): topic is string =>
  typeof topic === 'string' &&
  topic.length > 0 &&
  topic.length <= MAX_TOPIC_LENGTH;

const isRequestId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= MAX_REQUEST_ID_LENGTH;

/** One key per (session topic, request id): a newline is in neither. */
const requestKey = (topic: string, requestId: string): string =>
  `${topic}\n${requestId}`;

/**
 * Pairing topics a link named, waiting for the proposal it brings. A dApp may
 * send more proposals over the same pairing later (a reconnect), so the mark
 * is handed to the first proposal admitted on it and then gone.
 */
const linkedPairings = new MarkSet();
/** (pairing topic, proposal id) pairs: a mark covers that proposal alone. */
const linkedProposals = new MarkSet();
/** (session topic, request id) pairs: a mark covers that request alone. */
const linkedRequests = new MarkSet();

// --- Links the wallet opened itself, which the OS may hand straight back ---

const MAX_SELF_OPENED = 8;
const SELF_OPENED_TTL_MS = 60_000;
const selfOpened: { url: string; at: number }[] = [];

function dropStaleSelfOpened(now: number): void {
  for (let i = selfOpened.length - 1; i >= 0; i--) {
    if (now - selfOpened[i].at > SELF_OPENED_TTL_MS) selfOpened.splice(i, 1);
  }
}

/**
 * Record a link the wallet is about to open itself (a page in its browser
 * opening a `wc:` link, say). If the OS hands it back within 60 seconds,
 * noteOsLink ignores it once: it did not come from another app.
 */
export function noteSelfOpenedLink(url: unknown): void {
  if (typeof url !== 'string') return;
  const now = Date.now();
  dropStaleSelfOpened(now);
  selfOpened.push({ url, at: now });
  while (selfOpened.length > MAX_SELF_OPENED) selfOpened.shift();
}

/** True (and forgotten) when the wallet itself opened `url` recently. */
function takeSelfOpened(url: string): boolean {
  dropStaleSelfOpened(Date.now());
  const index = selfOpened.findIndex((entry) => entry.url === url);
  if (index < 0) return false;
  selfOpened.splice(index, 1);
  return true;
}

export function clearLinkMarks(): void {
  linkedPairings.clear();
  linkedProposals.clear();
  linkedRequests.clear();
  selfOpened.length = 0;
}

registerWipeReset('walletconnect-return-links', clearLinkMarks);

/** The wc: URI a wallet link wraps, unwrapped once as the link handlers do. */
function unwrapped(url: string): string | null {
  if (url.startsWith('voi://connect?')) {
    return new URLSearchParams(url.slice('voi://connect?'.length)).get(
      'wc_uri'
    );
  }
  if (url.startsWith('voi://wc?')) {
    return new URLSearchParams(url.slice('voi://wc?'.length)).get('uri');
  }
  if (url.startsWith('https://')) {
    const parsed = new URL(url);
    if (
      parsed.hostname !== 'www.getvoi.app' ||
      !parsed.pathname.startsWith('/wc')
    ) {
      return null;
    }
    const uri = parsed.searchParams.get('uri');
    return uri ? decodeURIComponent(uri) : null;
  }
  return null;
}

function markLink(url: string): void {
  const wake = wakeLinkSessionTopic(url);
  if (wake.wake) {
    // Only a wake link naming both its session and its request marks it.
    if (isTopic(wake.sessionTopic) && isRequestId(wake.requestId)) {
      linkedRequests.add(requestKey(wake.sessionTopic, wake.requestId));
    }
    return;
  }
  if (isWalletConnectPairingUri(url)) {
    const topic = parseWalletConnectUri(url).topic;
    if (isTopic(topic)) linkedPairings.add(topic);
  }
}

/**
 * Record a link the OS delivered: a request link marks that one request (its
 * session topic and request id), a pairing link marks its pairing. Scanned
 * links and links the wallet opened itself are never noted. Never throws.
 */
export function noteOsLink(url: unknown): void {
  try {
    if (typeof url !== 'string') return;
    if (takeSelfOpened(url)) return;
    markLink(url);
    const inner = unwrapped(url);
    if (inner) markLink(inner);
  } catch {
    // A link that cannot be read marks nothing.
  }
}

/**
 * Call once a v2 proposal is admitted to be shown: if a link named its
 * pairing, that link brought this proposal, and the pairing mark moves to it.
 * A later proposal on the same pairing finds no mark. Never throws.
 */
export function bindProposalToLink(ref: RequestRef | null | undefined): void {
  if (!ref || ref.version !== 2 || ref.kind !== 'proposal') return;
  if (typeof ref.topic !== 'string' || !linkedPairings.has(ref.topic)) return;
  const id = String(ref.id);
  linkedPairings.delete(ref.topic);
  if (isRequestId(id)) linkedProposals.add(requestKey(ref.topic, id));
}

export function arrivedByLink(ref: RequestRef | null | undefined): boolean {
  if (!ref || ref.version !== 2 || typeof ref.topic !== 'string') return false;
  if (ref.kind === 'proposal') {
    return linkedProposals.has(requestKey(ref.topic, String(ref.id)));
  }
  if (ref.kind === 'request') {
    return linkedRequests.has(requestKey(ref.topic, String(ref.id)));
  }
  return false;
}

// --- The plan for a result card, and the tap that carries it out ---

export type ReturnPlan =
  { kind: 'background' } | { kind: 'open'; scheme: string } | { kind: 'hint' };

export function returnPlan(
  result: QueueResult | null | undefined,
  waiting: number,
  os: string,
  arrived: boolean
): ReturnPlan | null {
  if (!result || result.ref.version !== 2) return null;
  if (waiting > 0 || !arrived) return null;
  if (os === 'android') return { kind: 'background' };
  if (os !== 'ios') return null;
  const scheme = returnSchemeOf(`${result.dapp?.returnScheme ?? ''}://`);
  return scheme ? { kind: 'open', scheme } : { kind: 'hint' };
}

export type ReturnOutcome = 'done' | 'skipped' | 'failed';

export interface ReturnQueue {
  getSnapshot(): QueueSnapshot;
  dismissResult(ref?: RequestRef): boolean;
}

/** Fixed text: the platform's error names the URL. */
export const RETURN_FAILED_WARNING =
  '[WalletConnect] Return to the dApp failed';

/**
 * Carry out `plan` for the result `ref`. 'skipped' when a request now waits
 * (the host shows it instead); 'failed' when iOS could not open the dApp.
 */
export async function performReturn(
  plan: ReturnPlan,
  ref: RequestRef,
  queue: ReturnQueue
): Promise<ReturnOutcome> {
  if (queue.getSnapshot().waiting.length > 0) return 'skipped';
  if (plan.kind === 'background') {
    if (queue.dismissResult(ref)) BackHandler.exitApp();
    return 'done';
  }
  if (plan.kind !== 'open') return 'skipped';
  const scheme = returnSchemeOf(`${plan.scheme}://`);
  if (!scheme) {
    console.warn(RETURN_FAILED_WARNING);
    return 'failed';
  }
  try {
    await Linking.openURL(`${scheme}://`);
  } catch {
    console.warn(RETURN_FAILED_WARNING);
    return 'failed';
  }
  queue.dismissResult(ref);
  return 'done';
}
