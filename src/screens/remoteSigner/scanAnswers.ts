/** How a scanner screen answers AnimatedQRScanner about the codes it reads. */
import { useCallback, useRef } from 'react';
import type { AlertOptions } from 'react-native';
import type { ScanAnswer } from '@/components/remoteSigner/AnimatedQRScanner';
import { wipedSince, wipeEpoch } from '@/services/wipe/gate';

type ShowAlert = (
  title: string,
  message: string,
  buttons?: { text: string; onPress: () => void; style?: 'cancel' }[],
  options?: AlertOptions
) => void;

/**
 * Shows an alert with an OK button, or with Cancel and Try Again. Resolves once
 * it is closed: to true for Try Again.
 */
export function alertUntilClosed(
  showAlert: ShowAlert,
  title: string,
  message: string,
  canRetry = false
): Promise<boolean> {
  return new Promise((resolve) => {
    const close = () => resolve(false);
    showAlert(
      title,
      message,
      canRetry
        ? [
            { text: 'Cancel', style: 'cancel', onPress: close },
            { text: 'Try Again', onPress: () => resolve(true) },
          ]
        : [{ text: 'OK', onPress: close }],
      // Android closes an open alert, with no button pressed, to show another.
      { onDismiss: close }
    );
  });
}

interface OpenCode {
  code: string;
  answer: Promise<void | false>;
  wipeEpoch: number;
}

/**
 * Handles one code at a time. The scanner waits for its answer, but it starts
 * over when the lock cover lifts or the screen gains focus, and may then read a
 * code while an earlier one is still being checked or has its alert open. The
 * same code gets the same answer; another one is handled once the earlier one
 * was refused, and dropped if that was accepted.
 */
export function useOneCodeAtATime() {
  const openRef = useRef<OpenCode | null>(null);

  return useCallback(
    (code: string, handle: () => ScanAnswer): Promise<void | false> => {
      // A wipe drops the alerts that wait for the unlock, so a code from before
      // it may never be answered.
      const earlier =
        openRef.current && !wipedSince(openRef.current.wipeEpoch)
          ? openRef.current
          : null;
      if (earlier?.code === code) return earlier.answer;

      const answer = (async () => {
        if (earlier && (await earlier.answer) !== false) return;
        return handle();
      })();
      const opened = { code, answer, wipeEpoch: wipeEpoch() };
      openRef.current = opened;
      const close = () => {
        if (openRef.current === opened) openRef.current = null;
      };
      answer.then(close, close);
      return answer;
    },
    []
  );
}
