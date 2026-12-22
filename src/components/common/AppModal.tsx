import React from 'react';
import { Modal, type ModalProps } from 'react-native';
import { useCoverPaused } from '@/hooks/useCoverPaused';

/**
 * React Native's Modal, hidden while the app's lock cover is up. A Modal draws
 * in its own native window above the cover, so one left open at lock time would
 * stay readable and usable over the lock screen. The children unmount while it
 * is hidden: state that must survive a lock belongs above it.
 *
 * Do not put another native Modal inside it. iOS cannot dismiss both at once:
 * on a lock the outer one would stay on screen, empty, over the lock screen.
 */
export function AppModal(props: ModalProps) {
  const covered = useCoverPaused();
  return <Modal {...props} visible={(props.visible ?? true) && !covered} />;
}
