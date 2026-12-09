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

// --- Link marks: which pairings and sessions came in through an OS link ---

const MAX_MARKS = 64;
const MAX_TOPIC_LENGTH = 128;

class MarkSet {
  private readonly topics = new Set<string>();

  add(topic: unknown): void {
    if (
      typeof topic !== 'string' ||
      topic.length === 0 ||
      topic.length > MAX_TOPIC_LENGTH
    ) {
      return;
    }
    this.topics.delete(topic);
    this.topics.add(topic);
    while (this.topics.size > MAX_MARKS) {
      const oldest = this.topics.values().next().value;
      if (oldest === undefined) break;
      this.topics.delete(oldest);
    }
  }

  has(topic: string): boolean {
    return this.topics.has(topic);
  }

  clear(): void {
    this.topics.clear();
  }
}

const linkedPairings = new MarkSet();
const linkedSessions = new MarkSet();

export function clearLinkMarks(): void {
  linkedPairings.clear();
  linkedSessions.clear();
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
  if (wake.sessionTopic) {
    linkedSessions.add(wake.sessionTopic);
    return;
  }
  if (isWalletConnectPairingUri(url)) {
    linkedPairings.add(parseWalletConnectUri(url).topic);
  }
}

/**
 * Record a link the OS delivered: a request link marks its session, a pairing
 * link marks its pairing. Scanned links are never noted. Never throws.
 */
export function noteOsLink(url: unknown): void {
  try {
    if (typeof url !== 'string') return;
    markLink(url);
    const inner = unwrapped(url);
    if (inner) markLink(inner);
  } catch {
    // A link that cannot be read marks nothing.
  }
}

/** A session approved on a pairing that came by link came by link too. */
export function noteApprovedSession(
  pairingTopic: unknown,
  sessionTopic: unknown
): void {
  if (typeof pairingTopic === 'string' && linkedPairings.has(pairingTopic)) {
    linkedSessions.add(sessionTopic);
  }
}

export function arrivedByLink(ref: RequestRef | null | undefined): boolean {
  if (!ref || ref.version !== 2 || typeof ref.topic !== 'string') return false;
  if (ref.kind === 'proposal') return linkedPairings.has(ref.topic);
  if (ref.kind === 'request') return linkedSessions.has(ref.topic);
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
