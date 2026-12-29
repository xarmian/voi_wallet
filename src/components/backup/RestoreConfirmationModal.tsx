import { GlassSurface } from '@/components/common/GlassSurface';
import React from 'react';
import { useCoverPaused } from '@/hooks/useCoverPaused';
import { restoreConfirmationKeysLine } from '@/services/backup/backupReport';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
} from 'react-native';
import { NativeModal } from '@/components/common/NativeModal';
import { Ionicons } from '@/components/common/Ionicons';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { BackupInfo } from '@/services/backup';
import {
  RESTORE_ADDS_TEXT,
  SETTINGS_STAY_TEXT,
} from '@/services/backup/restoreReport';

interface RestoreConfirmationModalProps {
  visible: boolean;
  backupInfo: BackupInfo | null;
  /** The wallet already has accounts: settings and friends are not taken. */
  deviceHasAccounts: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function RestoreConfirmationModal({
  visible,
  backupInfo,
  deviceHasAccounts,
  onCancel,
  onConfirm,
}: RestoreConfirmationModalProps) {
  const covered = useCoverPaused();
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  if (!backupInfo) return null;

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const keysLine = restoreConfirmationKeysLine(backupInfo.incomplete);
  const hasLedgerAccounts = backupInfo.accountTypes.ledger > 0;

  return (
    <NativeModal visible={visible && !covered} transparent animationType="fade">
      <View style={styles.overlay}>
        <GlassSurface level={3} style={styles.modal}>
          <ScrollView showsVerticalScrollIndicator={false}>
            <Text style={styles.title}>Restore Backup</Text>
            <Text style={styles.subtitle}>
              You are about to restore the following backup:
            </Text>

            {/* Backup Info */}
            <View style={styles.infoCard}>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Created</Text>
                <Text style={styles.infoValue}>
                  {formatDate(backupInfo.createdAt)}
                </Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>App Version</Text>
                <Text style={styles.infoValue}>{backupInfo.appVersion}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>Total Accounts</Text>
                <Text style={styles.infoValue}>{backupInfo.accountCount}</Text>
              </View>
            </View>

            {/* Account Breakdown */}
            <Text style={styles.sectionTitle}>Accounts to Restore</Text>
            <View style={styles.accountsCard}>
              {backupInfo.accountTypes.standard > 0 && (
                <View style={styles.accountRow}>
                  <Ionicons name="wallet" size={18} color={colors.primary} />
                  <Text style={styles.accountLabel}>Standard Accounts</Text>
                  <Text style={styles.accountCount}>
                    {backupInfo.accountTypes.standard}
                  </Text>
                </View>
              )}
              {backupInfo.accountTypes.watch > 0 && (
                <View style={styles.accountRow}>
                  <Ionicons name="eye" size={18} color={colors.primary} />
                  <Text style={styles.accountLabel}>Watch Accounts</Text>
                  <Text style={styles.accountCount}>
                    {backupInfo.accountTypes.watch}
                  </Text>
                </View>
              )}
              {backupInfo.accountTypes.rekeyed > 0 && (
                <View style={styles.accountRow}>
                  <Ionicons name="key" size={18} color={colors.primary} />
                  <Text style={styles.accountLabel}>Rekeyed Accounts</Text>
                  <Text style={styles.accountCount}>
                    {backupInfo.accountTypes.rekeyed}
                  </Text>
                </View>
              )}
              {backupInfo.accountTypes.ledger > 0 && (
                <View style={styles.accountRow}>
                  <Ionicons
                    name="hardware-chip"
                    size={18}
                    color={colors.primary}
                  />
                  <Text style={styles.accountLabel}>Ledger Accounts</Text>
                  <Text style={styles.accountCount}>
                    {backupInfo.accountTypes.ledger}
                  </Text>
                </View>
              )}
              {backupInfo.accountTypes.postQuantum > 0 && (
                <View style={styles.accountRow}>
                  <Ionicons
                    name="shield-half"
                    size={18}
                    color={colors.primary}
                  />
                  <Text style={styles.accountLabel}>Post-quantum Accounts</Text>
                  <Text style={styles.accountCount}>
                    {backupInfo.accountTypes.postQuantum}
                  </Text>
                </View>
              )}
              {backupInfo.hasFriends && !deviceHasAccounts && (
                <View style={styles.accountRow}>
                  <Ionicons name="people" size={18} color={colors.primary} />
                  <Text style={styles.accountLabel}>Friends</Text>
                  <Text style={styles.accountCount}>
                    {backupInfo.friendsCount}
                  </Text>
                </View>
              )}
            </View>

            {/* Warnings */}
            <View style={styles.warningContainer}>
              <Ionicons
                name="information-circle"
                size={18}
                color={colors.primary}
              />
              <Text style={styles.warningText}>
                {RESTORE_ADDS_TEXT}
                {deviceHasAccounts ? ` ${SETTINGS_STAY_TEXT}` : ''}
              </Text>
            </View>

            {keysLine && <Text style={styles.warningText}>{keysLine}</Text>}

            {hasLedgerAccounts && (
              <View style={styles.ledgerWarningContainer}>
                <Ionicons
                  name="hardware-chip"
                  size={18}
                  color={colors.warning}
                />
                <Text style={styles.ledgerWarningText}>
                  Ledger accounts will need to be re-paired with your device
                  after restore.
                </Text>
              </View>
            )}
          </ScrollView>

          {/* Buttons */}
          <View style={styles.buttons}>
            <TouchableOpacity
              style={[styles.button, styles.cancelButton]}
              onPress={onCancel}
            >
              <Text style={styles.cancelButtonText}>Cancel</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.button, styles.confirmButton]}
              onPress={onConfirm}
            >
              <Ionicons
                name="cloud-download"
                size={18}
                color={colors.buttonText}
              />
              <Text style={styles.confirmButtonText}>Restore</Text>
            </TouchableOpacity>
          </View>
        </GlassSurface>
      </View>
    </NativeModal>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
    },
    modal: {
      width: '100%',
      maxWidth: 420,
      maxHeight: '85%',
      borderRadius: theme.borderRadius.xxl,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 24,
      ...theme.shadows.lg,
    },
    title: {
      ...theme.typography.heading2,
      color: theme.colors.text,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: 14,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      marginTop: theme.spacing.sm,
      marginBottom: theme.spacing.lg,
    },
    infoCard: {
      backgroundColor: theme.glassLevels[1].fill,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.lg,
    },
    infoRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingVertical: theme.spacing.sm,
    },
    infoLabel: {
      fontSize: 14,
      color: theme.colors.textMuted,
    },
    infoValue: {
      fontSize: 14,
      color: theme.colors.text,
      fontWeight: '500',
    },
    sectionTitle: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: theme.spacing.sm,
    },
    accountsCard: {
      backgroundColor: theme.glassLevels[1].fill,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.lg,
    },
    accountRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: theme.spacing.sm,
    },
    accountLabel: {
      flex: 1,
      fontSize: 14,
      color: theme.colors.text,
      marginLeft: theme.spacing.md,
    },
    accountCount: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.primary,
    },
    warningContainer: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      backgroundColor: theme.colors.errorLight,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      marginBottom: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.colors.error,
    },
    warningText: {
      flex: 1,
      marginLeft: theme.spacing.sm,
      fontSize: 13,
      color: theme.colors.text,
      lineHeight: 18,
    },
    ledgerWarningContainer: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      backgroundColor: theme.colors.warningLight,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      marginBottom: theme.spacing.lg,
      borderWidth: 1,
      borderColor: theme.colors.warning,
    },
    ledgerWarningText: {
      flex: 1,
      marginLeft: theme.spacing.sm,
      fontSize: 13,
      color: theme.colors.text,
      lineHeight: 18,
    },
    buttons: {
      flexWrap: 'wrap',
      rowGap: theme.spacing.sm,
      flexDirection: 'row',
      justifyContent: 'flex-end',
      marginTop: theme.spacing.md,
      paddingTop: theme.spacing.md,
      borderTopWidth: 1,
      borderTopColor: theme.colors.borderLight,
    },
    button: {
      minHeight: 48,
      flexShrink: 1,
      minWidth: 100,
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelButton: {
      backgroundColor: theme.glassLevels[1].fill,
      marginRight: theme.spacing.md,
    },
    cancelButtonText: {
      color: theme.colors.textSecondary,
      fontSize: 15,
      fontWeight: '500',
    },
    confirmButton: {
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
    },
    confirmButtonText: {
      flexShrink: 1,
      textAlign: 'center',
      color: theme.colors.buttonText,
      fontSize: 15,
      fontWeight: '600',
      marginLeft: theme.spacing.sm,
    },
  });
