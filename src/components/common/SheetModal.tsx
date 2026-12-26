import React, {
  useEffectEvent,
  useLayoutEffect,
  useSyncExternalStore,
  type PropsWithChildren,
  type ReactNode,
  type Ref,
} from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import {
  BottomSheetModal,
  useBottomSheet,
  type BottomSheetModalProps,
} from '@gorhom/bottom-sheet';
import { isCovered } from '@/utils/lockCover';
import { addOpenSheet } from '@/utils/openSheets';

let openSheets = 0;
const listeners = new Set<() => void>();

export const isSheetOpen = () => openSheets > 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function countSheet(change: 1 | -1) {
  openSheets += change;
  listeners.forEach((listener) => listener());
}

/** The library mounts this when a sheet is presented, until it has closed. */
function OpenSheet({ children }: PropsWithChildren) {
  useLayoutEffect(() => {
    countSheet(1);
    return () => countSheet(-1);
  }, []);
  return <>{children}</>;
}

/**
 * Closes the sheet it is drawn in for a link (closeSheets) and on Android's
 * Back, and keeps Back from the screen behind until the close has finished.
 */
function CloseFromOutside() {
  const { close } = useBottomSheet();
  const onBack = useEffectEvent(() => {
    // Nobody can see the sheet under the lock cover.
    if (!isCovered()) close();
    return true;
  });
  // Under the lock cover too: the link's screen opens there at the same moment.
  const onLink = useEffectEvent(() => close());
  useLayoutEffect(() => addOpenSheet(() => onLink()), []);
  // Registered once: Back asks the newest listener first, so registering again
  // would put a lower sheet ahead of the one above it. A layout effect, so
  // there is a listener whenever isSheetOpen() is true.
  useLayoutEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () =>
      onBack()
    );
    return () => subscription.remove();
  }, []);
  return null;
}

type SheetModalProps = Omit<
  BottomSheetModalProps,
  'accessible' | 'containerComponent' | 'children'
> & { ref?: Ref<BottomSheetModal>; children: ReactNode };

/**
 * The library's BottomSheetModal, usable with a screen reader and closed by
 * Android's Back and by a link. The library marks a sheet's content as one accessible
 * element, which on iOS hides everything inside it.
 */
export function SheetModal({ ref, children, ...props }: SheetModalProps) {
  return (
    <BottomSheetModal
      {...props}
      ref={ref}
      accessible={false}
      containerComponent={OpenSheet}
    >
      {children}
      <CloseFromOutside />
    </BottomSheetModal>
  );
}

/**
 * Hides its children from screen readers while a sheet is open, so focus
 * cannot leave the sheet. The sheets draw outside it, in their provider's host.
 */
export function HiddenBehindSheet({ children }: PropsWithChildren) {
  const hidden = useSyncExternalStore(subscribe, isSheetOpen);
  return (
    <View
      style={styles.fill}
      collapsable={false}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
