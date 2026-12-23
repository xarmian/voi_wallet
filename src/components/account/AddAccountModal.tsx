import { bottomSheetColumnStyle } from '@/constants/layout';
import React, { useCallback, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Ionicons } from '@/components/common/Ionicons';
import { SheetModal } from '@/components/common/SheetModal';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useBottomSheetModalVisibility } from '@/hooks/useBottomSheetModalVisibility';
import { BottomSheetBackdrop, BottomSheetView } from '@gorhom/bottom-sheet';
import type { BottomSheetModal } from '@gorhom/bottom-sheet';
import { BottomSheetDefaultBackdropProps } from '@gorhom/bottom-sheet/lib/typescript/components/bottomSheetBackdrop/types';

interface AddAccountModalProps {
  isVisible: boolean;
  onClose: () => void;
  onCreateAccount: () => void;
  onImportAccount: () => void;
  onImportQRAccount: () => void;
  onAddWatchAccount: () => void;
  onImportLedgerAccount: () => void;
  /** Hide watch account option - used in airgap mode where only signable accounts are relevant */
  airgapMode?: boolean;
}

export default function AddAccountModal({
  isVisible,
  onClose,
  onCreateAccount,
  onImportAccount,
  onImportQRAccount,
  onAddWatchAccount,
  onImportLedgerAccount,
  airgapMode = false,
}: AddAccountModalProps) {
  const bottomSheetRef = useRef<BottomSheetModal>(null);
  // Open/close the bottom sheet based on visibility (guarded, TASK-432)
  const { onChange: syncSheetVisibility, onDismiss: handleSheetDismiss } =
    useBottomSheetModalVisibility(bottomSheetRef, isVisible);

  // Handle sheet changes
  const handleSheetChanges = useCallback(
    (index: number) => {
      syncSheetVisibility(index);
      if (index === -1) {
        onClose();
      }
    },
    [onClose, syncSheetVisibility]
  );

  // Render backdrop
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

  // Handle account creation - navigate to proper backup flow
  const handleCreateAccount = useCallback(async () => {
    onClose();
    onCreateAccount(); // This will navigate to CreateAccountScreen
  }, [onClose, onCreateAccount]);

  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  const accountOptions = useMemo(() => {
    const allOptions = [
      {
        id: 'create',
        title: 'Create New Account',
        subtitle: 'Generate a new account and backup its recovery phrase',
        icon: 'add-circle-outline' as const,
        onPress: handleCreateAccount,
      },
      {
        id: 'import',
        title: 'Import Account',
        subtitle: 'Import existing account with seed phrase or private key',
        icon: 'download-outline' as const,
        onPress: () => {
          onClose();
          onImportAccount();
        },
      },
      {
        id: 'ledger',
        title: 'Connect Ledger',
        subtitle: 'Import accounts secured by a Ledger hardware wallet',
        icon: 'hardware-chip-outline' as const,
        onPress: () => {
          onClose();
          onImportLedgerAccount();
        },
      },
      {
        id: 'importQR',
        title: 'Import via QR Code',
        subtitle: 'Scan QR codes to import multiple accounts',
        icon: 'qr-code-outline' as const,
        onPress: () => {
          onClose();
          onImportQRAccount();
        },
      },
      {
        id: 'watch',
        title: 'Add Watch Account',
        subtitle: 'Monitor an account without private key access',
        icon: 'eye-outline' as const,
        onPress: () => {
          onClose();
          onAddWatchAccount();
        },
      },
    ];

    // In airgap mode, hide watch account option since watch accounts can't sign
    if (airgapMode) {
      return allOptions.filter((option) => option.id !== 'watch');
    }

    return allOptions;
  }, [
    airgapMode,
    handleCreateAccount,
    onClose,
    onImportAccount,
    onImportLedgerAccount,
    onImportQRAccount,
    onAddWatchAccount,
  ]);

  return (
    <SheetModal
      containerStyle={bottomSheetColumnStyle}
      ref={bottomSheetRef}
      enableDynamicSizing
      onChange={handleSheetChanges}
      onDismiss={handleSheetDismiss}
      backdropComponent={renderBackdrop}
      enablePanDownToClose
      handleIndicatorStyle={styles.indicator}
      backgroundStyle={styles.bottomSheetBackground}
    >
      <BottomSheetView style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.title}>Add Account</Text>
          <TouchableOpacity
            onPress={onClose}
            style={styles.closeButton}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <Ionicons name="close" size={24} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {/* Account Options */}
        <GlassSurface level={2} style={styles.optionsContainer}>
          {accountOptions.map((option) => (
            <TouchableOpacity
              key={option.id}
              style={styles.optionItem}
              onPress={option.onPress}
              activeOpacity={0.7}
            >
              <View style={styles.optionIcon}>
                <Ionicons
                  name={option.icon}
                  size={24}
                  color={colors.primaryDark}
                />
              </View>
              <View style={styles.optionContent}>
                <Text style={styles.optionTitle}>{option.title}</Text>
                <Text style={styles.optionSubtitle}>{option.subtitle}</Text>
              </View>
              <Ionicons
                name="chevron-forward"
                size={20}
                color={colors.textMuted}
              />
            </TouchableOpacity>
          ))}
        </GlassSurface>
      </BottomSheetView>
    </SheetModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { flex: 1, paddingBottom: theme.spacing.lg },
    // Opaque: a bottom sheet mounts no blur view, so a translucent fill
    // would let the screen behind show through.
    bottomSheetBackground: {
      backgroundColor: theme.colors.modalBackground,
      borderTopLeftRadius: theme.borderRadius.xxl,
      borderTopRightRadius: theme.borderRadius.xxl,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
    },
    indicator: {
      backgroundColor: theme.colors.textMuted,
      width: 36,
      height: 4,
    },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
    },
    title: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      flexShrink: 1,
    },
    closeButton: {
      minHeight: 44,
      minWidth: 44,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.colors.surfacePressed,
      borderRadius: theme.borderRadius.pill,
    },
    optionsContainer: {
      borderRadius: theme.borderRadius.xl,
      marginHorizontal: theme.spacing.md,
    },
    optionItem: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: 12,
    },
    optionIcon: {
      width: 36,
      height: 36,
      borderRadius: theme.borderRadius.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.colors.primaryLight,
      marginRight: 12,
    },
    optionContent: {
      flex: 1,
    },
    optionTitle: {
      ...theme.typography.body,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 2,
    },
    optionSubtitle: {
      ...theme.typography.bodySmall,
      color: theme.colors.textSecondary,
    },
  });
