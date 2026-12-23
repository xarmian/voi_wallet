/**
 * PinRemovedSignal
 *
 * AuthContext reads whether a PIN exists at boot and keeps the answer. The
 * forgotten-PIN step removes the credential in the storage layer, which must
 * not import React or AuthContext, so it reports the removal here and
 * AuthContext, the one listener, stops believing there is a PIN. Without it a
 * lock before the new PIN is set would ask for a PIN that no longer exists.
 *
 * A throwing listener is logged by error kind only and never escapes into the
 * storage call, so it cannot cut the removal short.
 */

import { errorKind } from '@/utils/logRedaction';

let listener: (() => void) | null = null;

export const PinRemovedSignal = {
  /** The storage layer: the PIN credential is gone, every copy of it. */
  notify(): void {
    try {
      listener?.();
    } catch (error) {
      console.warn('[PinRemovedSignal] listener failed', errorKind(error));
    }
  },
  /** AuthContext registers itself here; returns the unregister. */
  setListener(next: () => void): () => void {
    listener = next;
    return () => {
      if (listener === next) listener = null;
    };
  },
};
