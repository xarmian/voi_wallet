import React, { useEffect, useState } from 'react';
import { Modal, Platform, type ModalProps } from 'react-native';

/** How long to wait for iOS to show a window before giving up on it. */
const SHOW_TIMEOUT_MS = 5000;

/**
 * React Native's Modal, made safe to close while iOS is still opening it.
 *
 * iOS queues a window that is asked for while another one is closing. If that
 * window is told to close before it has shown, iOS ignores the close and shows
 * it anyway: empty, on top, taking every touch, with nothing left to close it.
 * So on iOS a window told to close too early stays open, without its children,
 * until onShow says it is there; only then is it closed.
 *
 * It must stay mounted to do that. A window that is unmounted too early is
 * closed by the native module modules/voi-modal-close. Screens use AppModal,
 * which also hides the window under the lock cover.
 */
export function NativeModal(props: ModalProps) {
  return Platform.OS === 'ios' ? <IosModal {...props} /> : <Modal {...props} />;
}

function IosModal({ visible = true, onShow, children, ...props }: ModalProps) {
  // Asked to open, and onShow has not come yet.
  const [opening, setOpening] = useState(visible);
  // Closed before it had shown: no children until it is opened again.
  const [emptied, setEmptied] = useState(false);
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    setEmptied(!visible && opening);
    if (visible) setOpening(true);
  }

  // iOS can drop a window for good. Give up then, so a later opening works.
  const waitingToClose = opening && !visible;
  useEffect(() => {
    if (!waitingToClose) return;
    const timer = setTimeout(() => setOpening(false), SHOW_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [waitingToClose]);

  return (
    <Modal
      {...props}
      visible={visible || opening}
      onShow={(event) => {
        setOpening(false);
        if (visible) onShow?.(event);
      }}
    >
      {emptied ? null : children}
    </Modal>
  );
}
