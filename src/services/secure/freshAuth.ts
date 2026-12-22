export type GroupPaymentReason =
  'approve_group_payment' | 'propose_group_payment';
export type GroupApprovalReason =
  GroupPaymentReason | 'approve_group_change' | 'propose_group_change';
export type FreshAuthReason =
  | GroupApprovalReason
  | 'reveal_recovery_phrase'
  | 'verify_backup'
  | 'export_backup'
  | 'export_private_key'
  | 'scan_found_accounts'
  | 'restore_found_account'
  | 'remove_found_account';
export type FreshAuthFailure =
  'cancelled' | 'unavailable' | 'busy' | 'timeout' | 'failed';

const messages: Record<FreshAuthFailure, string> = {
  cancelled: 'Authentication was cancelled',
  unavailable: 'Authentication is unavailable',
  busy: 'Authentication is already in progress',
  timeout: 'Authentication timed out',
  failed: 'Authentication failed',
};

export class FreshAuthError extends Error {
  readonly code: FreshAuthFailure;

  constructor(code: FreshAuthFailure) {
    super(messages[code]);
    this.name = 'FreshAuthError';
    this.code = code;
  }
}

export interface FreshAuthCapability {
  readonly __brand: 'FreshAuthCapability';
}
export type FreshAuthPrompter = (
  reason: FreshAuthReason,
  signal: AbortSignal
) => Promise<boolean>;

// The newest registration, last, is the one asked: a native Modal registers its
// own prompter while it is mounted, because iOS drops a second Modal presented
// over it.
const prompters: { prompter: FreshAuthPrompter }[] = [];
let promptOpen = false;
const capabilities = new WeakMap<
  FreshAuthCapability,
  { reason: FreshAuthReason; readsLeft: number; live: boolean }
>();

export function registerFreshAuthPrompter(p: FreshAuthPrompter): () => void {
  const entry = { prompter: p };
  prompters.push(entry);
  return () => {
    const index = prompters.indexOf(entry);
    if (index !== -1) prompters.splice(index, 1);
  };
}

export async function withFreshAuth<T>(
  reason: FreshAuthReason,
  fn: (cap: FreshAuthCapability) => Promise<T>,
  opts?: { maxReads?: number; timeoutMs?: number; signal?: AbortSignal }
): Promise<T> {
  if (!prompters.length) throw new FreshAuthError('unavailable');
  if (promptOpen) throw new FreshAuthError('busy');
  // A caller that has already gone away (its screen unmounted) reads nothing.
  if (opts?.signal?.aborted) throw new FreshAuthError('cancelled');
  promptOpen = true;
  const controller = new AbortController();
  // The caller's signal closes the open prompt and cancels the request, so an
  // unmounted screen cannot be left with an app-wide modal and a pending read.
  const onCallerAbort = () => controller.abort();
  opts?.signal?.addEventListener('abort', onCallerAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const currentPrompter = prompters.at(-1)?.prompter;
    if (!currentPrompter) throw new FreshAuthError('unavailable');
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Reject BEFORE aborting: the prompter reacts to the abort by resolving
        // false, and that must not win the race and relabel a timeout as a
        // cancel.
        reject(new FreshAuthError('timeout'));
        controller.abort();
      }, opts?.timeoutMs ?? 120000);
    });
    let authenticated: boolean;
    try {
      authenticated = await Promise.race([
        currentPrompter(reason, controller.signal),
        timeout,
      ]);
    } catch (error) {
      if (error instanceof FreshAuthError) throw error;
      throw new FreshAuthError('failed');
    } finally {
      // The timeout bounds the PROMPT only; a long export after a successful
      // prompt must not abort it.
      if (timer) clearTimeout(timer);
      timer = undefined;
    }
    if (!authenticated || opts?.signal?.aborted) {
      throw new FreshAuthError('cancelled');
    }
    const cap = Object.freeze({ __brand: 'FreshAuthCapability' as const });
    capabilities.set(cap, {
      reason,
      readsLeft: opts?.maxReads ?? 1,
      live: true,
    });
    try {
      return await fn(cap);
    } finally {
      const state = capabilities.get(cap)!;
      state.live = false;
      state.readsLeft = 0;
    }
  } finally {
    if (timer) clearTimeout(timer);
    opts?.signal?.removeEventListener('abort', onCallerAbort);
    promptOpen = false;
  }
}

export function consumeFreshAuth(
  cap: FreshAuthCapability,
  reason: FreshAuthReason
): void {
  const state = cap && capabilities.get(cap);
  if (
    !state ||
    !state.live ||
    state.readsLeft <= 0 ||
    state.reason !== reason
  ) {
    throw new FreshAuthError('failed');
  }
  state.readsLeft -= 1;
}
