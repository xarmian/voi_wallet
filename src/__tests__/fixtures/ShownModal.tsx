import React, { useEffect, useEffectEvent } from 'react';
import type { ModalProps } from 'react-native';

type Props = ModalProps & { native: React.ComponentType<ModalProps> };

/**
 * Jest's Modal, which never calls onShow, calling it when it becomes visible,
 * as a device does once the window is up. NativeModal waits for that call
 * before it closes a window.
 */
export function ShownModal({ native: Modal, ...props }: Props) {
  const { visible = true } = props;
  const show = useEffectEvent(() => props.onShow?.({} as never));
  useEffect(() => {
    if (visible) show();
  }, [visible]);
  return <Modal {...props} />;
}
