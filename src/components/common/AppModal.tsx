import React, { useEffectEvent, useLayoutEffect } from 'react';
import type { ModalProps } from 'react-native';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { addOpenSheet } from '@/utils/openSheets';
import { NativeModal } from './NativeModal';

type AppModalProps = ModalProps & {
  /**
   * Closes the modal when a link or notification tap opens something, which
   * would sit behind it. Only for pickers and small forms: leave it out where
   * the person signs, enters a secret or waits for running work.
   */
  onLink?: () => void;
};

/**
 * React Native's Modal, hidden while the app's lock cover is up. A Modal draws
 * in its own native window above the cover, so one left open at lock time would
 * stay readable and usable over the lock screen. The children unmount while it
 * is hidden: state that must survive a lock belongs above it.
 *
 * Do not put another native Modal inside it. iOS cannot dismiss both at once:
 * on a lock the outer one would stay on screen, empty, over the lock screen.
 */
export function AppModal({ onLink, visible = true, ...props }: AppModalProps) {
  const covered = useCoverPaused();
  // Under the lock cover too, or the modal would be back after the unlock.
  const closes = visible && !!onLink;
  const closeForLink = useEffectEvent(() => onLink?.());
  useLayoutEffect(
    () => (closes ? addOpenSheet(() => closeForLink()) : undefined),
    [closes]
  );
  return <NativeModal {...props} visible={visible && !covered} />;
}
