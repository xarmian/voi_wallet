import { bottomSheetColumnStyle } from '@/constants/layout';
import React, { useCallback, useRef } from 'react';
import { Alert, StyleSheet, Text } from 'react-native';
import { BottomSheetBackdrop, BottomSheetView } from '@gorhom/bottom-sheet';
import type { BottomSheetModal } from '@gorhom/bottom-sheet';
import { BottomSheetDefaultBackdropProps } from '@gorhom/bottom-sheet/lib/typescript/components/bottomSheetBackdrop/types';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SheetModal } from '@/components/common/SheetModal';
import { Theme } from '@/constants/themes';
import { useBottomSheetModalVisibility } from '@/hooks/useBottomSheetModalVisibility';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { switchNetworkByPerson } from '@/services/network/switchByPerson';
import { useIsNetworkSwitching } from '@/store/networkStore';
import type { NetworkId } from '@/types/network';
import NetworkList from './NetworkList';

interface NetworkSwitcherSheetProps {
  visible: boolean;
  onClose: () => void;
}

/**
 * The network pill's sheet: the available networks, and choosing one
 * switches to it. A switch chosen here puts every tab back at its root.
 */
export default function NetworkSwitcherSheet({
  visible,
  onClose,
}: NetworkSwitcherSheetProps) {
  const styles = useThemedStyles(createStyles);
  const insets = useSafeAreaInsets();
  const sheetRef = useRef<BottomSheetModal>(null);
  const { onChange: syncVisibility, onDismiss } = useBottomSheetModalVisibility(
    sheetRef,
    visible
  );
  const isSwitching = useIsNetworkSwitching();

  const handleChange = useCallback(
    (index: number) => {
      syncVisibility(index);
      if (index === -1) onClose();
    },
    [onClose, syncVisibility]
  );

  const renderBackdrop = useCallback(
    (props: BottomSheetDefaultBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
        opacity={0.5}
      />
    ),
    []
  );

  const handleSelect = useCallback(
    async (networkId: NetworkId) => {
      onClose();
      try {
        await switchNetworkByPerson(networkId);
      } catch (error) {
        Alert.alert(
          'Network Switch Failed',
          error instanceof Error ? error.message : 'Failed to switch network',
          [{ text: 'OK' }]
        );
      }
    },
    [onClose]
  );

  return (
    <SheetModal
      containerStyle={bottomSheetColumnStyle}
      ref={sheetRef}
      onChange={handleChange}
      onDismiss={onDismiss}
      backdropComponent={renderBackdrop}
      enablePanDownToClose
      handleIndicatorStyle={styles.indicator}
      backgroundStyle={styles.background}
    >
      <BottomSheetView
        style={[styles.content, { paddingBottom: 24 + insets.bottom }]}
      >
        <Text style={styles.title} accessibilityRole="header">
          Network
        </Text>
        <NetworkList
          onSelect={(networkId) => void handleSelect(networkId)}
          disabled={isSwitching}
        />
      </BottomSheetView>
    </SheetModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    // Opaque: the screen behind must not show through the sheet.
    background: {
      backgroundColor: theme.colors.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
    },
    indicator: {
      backgroundColor: theme.colors.textMuted,
      width: 36,
      height: 4,
      borderRadius: 2,
    },
    content: {
      paddingHorizontal: 16,
      paddingTop: 8,
      gap: 12,
    },
    title: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      marginLeft: theme.spacing.sm,
    },
  });
