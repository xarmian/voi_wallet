import React, {
  useLayoutEffect,
  useSyncExternalStore,
  type PropsWithChildren,
  type Ref,
} from 'react';
import { StyleSheet, View } from 'react-native';
import {
  BottomSheetModal,
  type BottomSheetModalProps,
} from '@gorhom/bottom-sheet';

let openSheets = 0;
const listeners = new Set<() => void>();

const isSheetOpen = () => openSheets > 0;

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

type SheetModalProps = Omit<
  BottomSheetModalProps,
  'accessible' | 'containerComponent'
> & { ref?: Ref<BottomSheetModal> };

/**
 * The library's BottomSheetModal, usable with a screen reader. The library
 * marks a sheet's content as one accessible element, which on iOS hides
 * everything inside it.
 */
export function SheetModal({ ref, ...props }: SheetModalProps) {
  return (
    <BottomSheetModal
      {...props}
      ref={ref}
      accessible={false}
      containerComponent={OpenSheet}
    />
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
