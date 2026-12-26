/**
 * useBottomSheetModalVisibility — drive a `BottomSheetModal` from an
 * `isVisible` prop without wedging it (TASK-432).
 *
 * @gorhom/bottom-sheet 5.2.10+ breaks the obvious declarative wrapper
 * (`isVisible ? present() : dismiss()` in an effect). A `dismiss()` that lands
 * while the modal's internal status is INITIAL latches DISMISSING and nothing
 * ever moves it back, so every later `present()` is silently dropped: the
 * sheet never opens again. Upstream: gorhom/react-native-bottom-sheet#2669
 * (open as of 5.2.14). The status is INITIAL before the first present, after
 * every close (unmount resets it), and for the frames between `present()` and
 * the open animation starting (`present()` defers its work to a frame).
 *
 * So this hook tracks the library's lifecycle and only acts from a settled
 * phase:
 *   closed     --present()-->  presenting
 *   presenting --onChange to an open index-->  open
 *   open       --dismiss()-->  closing
 *   closing    --onChange to an open index-->  open (the close was a no-op)
 *   presenting --hide held for HELD_HIDE_MS, then dismiss()-->  closing
 *   any        --onDismiss-->  closed
 * A visibility change that arrives mid-transition (presenting or closing) is
 * held and applied when the transition lands, never fired into the gap.
 *
 * "Open" means the open animation has SETTLED (onChange), not started
 * (onAnimate): a forceClose() issued before the sheet has moved off its closed
 * position is a no-op in the library, the open then completes, and no close
 * callback ever arrives. Dismissing from a settled position always animates.
 * If a sheet nonetheless settles open while we are closing, the close was a
 * no-op, so the hook re-enters open and reconciles again.
 *
 * An open that is interrupted never settles: a swipe on the content while the
 * sheet slides open stops the animation with the sheet already in its open
 * position, so no onChange follows and the library's index stays -1. A held
 * hide therefore waits only HELD_HIDE_MS. A close from there emits onDismiss
 * without onChange(-1), so the hook, not its callers, tells the parent: once
 * per close, on whichever of the two comes first.
 *
 * A held show is applied a render after onDismiss, not inside it: the parent
 * turns the close's onClose into isVisible=false in the same batch, and
 * presenting before that lands would flash the sheet open.
 *
 * Supported configuration: the library defaults animateOnMount=true and
 * enableDismissOnClose=true. With animateOnMount=false the open emits no
 * onChange, and with enableDismissOnClose=false a close never fires onDismiss,
 * so either would strand the phase.
 *
 * Callers pass `onChange` and `onDismiss` to the modal. `onClose` is called
 * when the sheet has closed, also when the parent asked for it.
 */

import { RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { BottomSheetModal } from '@gorhom/bottom-sheet';

/** By then an open has settled, or has at least moved, so dismiss() works. */
const HELD_HIDE_MS = 500;

type Phase = 'closed' | 'presenting' | 'open' | 'closing';

export interface BottomSheetModalVisibility {
  onChange: (index: number) => void;
  onDismiss: () => void;
}

export function useBottomSheetModalVisibility(
  sheetRef: RefObject<BottomSheetModal | null>,
  isVisible: boolean,
  onClose: () => void
): BottomSheetModalVisibility {
  const phaseRef = useRef<Phase>('closed');
  const wantedRef = useRef(isVisible);
  // Whether onClose has been called since the last present().
  const closeToldRef = useRef(false);
  // Bumped on onDismiss so the next reconcile runs after a render, by which
  // point a parent that mirrored the close into isVisible=false has landed.
  const [dismissals, setDismissals] = useState(0);

  const reconcile = useCallback(() => {
    if (wantedRef.current && phaseRef.current === 'closed') {
      phaseRef.current = 'presenting';
      closeToldRef.current = false;
      sheetRef.current?.present();
    } else if (!wantedRef.current && phaseRef.current === 'open') {
      phaseRef.current = 'closing';
      sheetRef.current?.dismiss();
    }
  }, [sheetRef]);

  useEffect(() => {
    wantedRef.current = isVisible;
    reconcile();
    if (isVisible || phaseRef.current !== 'presenting') return;
    // Safe from the INITIAL latch: present() ran before this hide, and its
    // frame is a zero-delay timer, so the sheet has long mounted by then. From
    // there the start of the open animation moves the status on again.
    const timer = setTimeout(() => {
      if (phaseRef.current !== 'presenting') return;
      phaseRef.current = 'closing';
      sheetRef.current?.dismiss();
    }, HELD_HIDE_MS);
    return () => clearTimeout(timer);
  }, [isVisible, dismissals, reconcile, sheetRef]);

  const onChange = useCallback(
    (index: number) => {
      if (index >= 0 && phaseRef.current !== 'closed') {
        phaseRef.current = 'open';
        reconcile();
      }
      if (index === -1) {
        closeToldRef.current = true;
        onClose();
      }
    },
    [reconcile, onClose]
  );

  const onDismiss = useCallback(() => {
    phaseRef.current = 'closed';
    setDismissals((n) => n + 1);
    if (!closeToldRef.current) {
      closeToldRef.current = true;
      onClose();
    }
  }, [onClose]);

  return { onChange, onDismiss };
}
