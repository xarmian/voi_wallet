import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { GlassSurface } from '@/components/common/GlassSurface';
import { GlassButton } from '@/components/common/GlassButton';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';

import LedgerConnectionModal from './ConnectionModal';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { formatAddress } from '@/utils/address';
import type { LedgerAccountMetadata, LedgerSigningInfo } from '@/types/wallet';
import {
  ledgerTransportService,
  LedgerDeviceInfo,
} from '@/services/ledger/transport';
import { SecureKeyManager } from '@/services/secure/keyManager';

export interface RekeyToLedgerProps {
  ledgerAccounts: LedgerAccountMetadata[];
  selectedAccountId?: string | null;
  onSelectAccount: (account: LedgerAccountMetadata | null) => void;
  onStatusUpdate?: (payload: {
    accountId: string | null;
    info: LedgerSigningInfo | null;
    isReady: boolean;
  }) => void;
  onImportLedgerAccounts?: () => void;
  isBusy?: boolean;
}

type LedgerStatusMap = Record<string, LedgerSigningInfo | null>;

type StatusIntent = 'connected' | 'available' | 'unavailable';
type StatusIconName = 'radio-button-on' | 'alert-circle' | 'close-circle';

// Semantic theme-colour keys per status intent. Resolved against the active
// theme so NFT-generated palettes stay consistent.
const statusIntentColorKeys: Record<
  StatusIntent,
  'success' | 'warning' | 'error'
> = {
  connected: 'success',
  available: 'warning',
  unavailable: 'error',
};

const statusIntentIcons: Record<StatusIntent, StatusIconName> = {
  connected: 'radio-button-on',
  available: 'alert-circle',
  unavailable: 'close-circle',
};

const RekeyToLedger: React.FC<RekeyToLedgerProps> = ({
  ledgerAccounts,
  selectedAccountId,
  onSelectAccount,
  onStatusUpdate,
  onImportLedgerAccounts,
  isBusy = false,
}) => {
  const { theme } = useTheme();
  const colors = useThemeColors();
  const styles = useThemedStyles(createStyles);

  const [statusMap, setStatusMap] = useState<LedgerStatusMap>({});
  const [isLoadingStatuses, setIsLoadingStatuses] = useState(false);
  const [connectionModalVisible, setConnectionModalVisible] = useState(false);
  const [selectedDevice, setSelectedDevice] = useState<LedgerDeviceInfo | null>(
    () => ledgerTransportService.getConnectedDevice() || null
  );
  const refreshCounterRef = useRef(0);

  const selectedAccount = useMemo(() => {
    if (!selectedAccountId) {
      return null;
    }
    return (
      ledgerAccounts.find((account) => account.id === selectedAccountId) || null
    );
  }, [ledgerAccounts, selectedAccountId]);

  const selectedStatus = useMemo(() => {
    if (!selectedAccount) {
      return null;
    }
    return statusMap[selectedAccount.id] ?? null;
  }, [selectedAccount, statusMap]);

  const connectedDevice = useMemo(
    () => ledgerTransportService.getConnectedDevice() || selectedDevice,
    [selectedDevice]
  );

  const refreshStatuses = useCallback(async () => {
    const refreshId = ++refreshCounterRef.current;

    if (ledgerAccounts.length === 0) {
      setStatusMap({});
      return;
    }

    setIsLoadingStatuses(true);
    try {
      const entries = await Promise.all(
        ledgerAccounts.map(async (account) => {
          try {
            const info = await SecureKeyManager.getLedgerSigningInfo(
              account.id,
              {
                lookupByAddress: false,
              }
            );
            return [account.id, info] as const;
          } catch (error) {
            console.warn('Failed to load Ledger status:', error);
            return [account.id, null] as const;
          }
        })
      );

      if (refreshId === refreshCounterRef.current) {
        const nextStatusMap = entries.reduce<LedgerStatusMap>(
          (acc, [id, info]) => {
            acc[id] = info;
            return acc;
          },
          {}
        );
        setStatusMap(nextStatusMap);
      }
    } finally {
      if (refreshId === refreshCounterRef.current) {
        setIsLoadingStatuses(false);
      }
    }
  }, [ledgerAccounts]);

  useEffect(() => {
    refreshStatuses();
  }, [refreshStatuses]);

  useEffect(() => {
    const unsubscribeConnected = ledgerTransportService.on(
      'connected',
      (device) => {
        setSelectedDevice(device);
        refreshStatuses();
      }
    );

    const unsubscribeDisconnected = ledgerTransportService.on(
      'disconnected',
      () => {
        setSelectedDevice(null);
        refreshStatuses();
      }
    );

    return () => {
      unsubscribeConnected?.();
      unsubscribeDisconnected?.();
    };
  }, [refreshStatuses]);

  useEffect(() => {
    if (!onStatusUpdate) {
      return;
    }
    const info = selectedStatus ?? null;
    const isReady =
      !!info && (info.isDeviceConnected || info.isDeviceAvailable);
    onStatusUpdate({
      accountId: selectedAccount?.id ?? null,
      info,
      isReady,
    });
  }, [onStatusUpdate, selectedAccount, selectedStatus]);

  const resolveStatusIntent = useCallback(
    (status: LedgerSigningInfo | null | undefined): StatusIntent => {
      if (!status) {
        return 'unavailable';
      }
      if (status.isDeviceConnected) {
        return 'connected';
      }
      if (status.isDeviceAvailable) {
        return 'available';
      }
      return 'unavailable';
    },
    []
  );

  const handleAccountPress = useCallback(
    (account: LedgerAccountMetadata) => {
      if (isBusy) {
        return;
      }
      onSelectAccount(account);
      if (account.deviceId) {
        const device = ledgerTransportService
          .getDevices()
          .find((item) => item.id === account.deviceId);
        if (device) {
          setSelectedDevice(device);
        }
      }
    },
    [isBusy, onSelectAccount]
  );

  const handleConnectPress = useCallback(() => {
    setConnectionModalVisible(true);
  }, []);

  const handleModalClose = useCallback(() => {
    setConnectionModalVisible(false);
  }, []);

  const handleModalConnected = useCallback(
    (device: LedgerDeviceInfo) => {
      setSelectedDevice(device);
      setConnectionModalVisible(false);
      refreshStatuses();
    },
    [refreshStatuses]
  );

  const handleModalDisconnected = useCallback(() => {
    refreshStatuses();
  }, [refreshStatuses]);

  const renderStatusPill = useCallback(
    (account: LedgerAccountMetadata) => {
      const status = statusMap[account.id];
      const intent = resolveStatusIntent(status);
      const color = colors[statusIntentColorKeys[intent]];
      const icon = statusIntentIcons[intent];

      let label = 'Device unavailable';
      if (intent === 'connected') {
        label = 'Device connected';
      } else if (intent === 'available') {
        label = 'Connect device to continue';
      }

      return (
        <View
          key={`${account.id}-status`}
          style={[styles.statusPill, { backgroundColor: theme.colors.surface }]}
        >
          <Ionicons name={icon} size={14} color={color} />
          <Text style={[styles.statusText, { color }]}>{label}</Text>
        </View>
      );
    },
    [colors, resolveStatusIntent, statusMap, styles, theme.colors.surface]
  );

  if (ledgerAccounts.length === 0) {
    return (
      <GlassSurface level={2} style={styles.emptyContainer}>
        <Ionicons
          name="hardware-chip-outline"
          style={{
            padding: theme.spacing.sm,
            backgroundColor: theme.colors.primaryLight,
            borderRadius: theme.borderRadius.lg,
          }}
          size={32}
          color={colors.textSecondary}
        />
        <Text style={[styles.emptyTitle, { color: colors.text }]}>
          No Ledger accounts available
        </Text>
        <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
          Import a Ledger account first, then rekey to it.
        </Text>
        {onImportLedgerAccounts ? (
          <GlassButton
            variant="primary"
            label="Import from Ledger"
            onPress={onImportLedgerAccounts}
          />
        ) : null}
      </GlassSurface>
    );
  }

  return (
    <GlassSurface level={2} style={styles.container}>
      <View style={styles.headerRow}>
        <View style={styles.titleGroup}>
          <Text style={[styles.title, { color: colors.text }]}>
            Ledger Signing Account
          </Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            Select the Ledger account that will control this address
          </Text>
        </View>
        <GlassButton
          variant="secondary"
          label="Connect Ledger"
          icon="bluetooth"
          onPress={handleConnectPress}
        />
      </View>

      {connectedDevice ? (
        <View
          style={[
            styles.deviceBanner,
            { backgroundColor: theme.colors.primaryLight },
          ]}
        >
          <Ionicons
            name="hardware-chip-outline"
            size={18}
            color={theme.colors.primary}
          />
          <View style={styles.deviceBannerText}>
            <Text
              style={[
                styles.deviceBannerTitle,
                { color: theme.colors.primaryDark },
              ]}
            >
              {connectedDevice.name || 'Ledger Device'}
            </Text>
            <Text
              style={[
                styles.deviceBannerSubtitle,
                { color: colors.textSecondary },
              ]}
            >
              {connectedDevice.type === 'ble' ? 'Bluetooth' : 'USB'} ·{' '}
              {connectedDevice.id}
            </Text>
          </View>
        </View>
      ) : null}

      <View style={styles.listContainer}>
        {isLoadingStatuses ? (
          <View style={styles.loadingRow}>
            <ActivityIndicator color={theme.colors.primary} size="small" />
            <Text style={[styles.loadingText, { color: colors.textSecondary }]}>
              Checking Ledger status...
            </Text>
          </View>
        ) : null}

        {ledgerAccounts.map((account) => {
          const isSelected = selectedAccount?.id === account.id;
          const status = statusMap[account.id];
          const intent = resolveStatusIntent(status);
          const borderColor = isSelected
            ? theme.colors.success
            : theme.colors.borderLight;

          return (
            <TouchableOpacity
              key={account.id}
              style={[
                styles.accountCard,
                {
                  borderColor,
                  backgroundColor: isSelected
                    ? theme.colors.successLight
                    : theme.glassLevels[1].fill,
                },
              ]}
              onPress={() => handleAccountPress(account)}
            >
              <View style={styles.accountHeader}>
                <Text style={[styles.accountLabel, { color: colors.text }]}>
                  {account.label || 'Ledger Account'}
                </Text>
                <View style={styles.intentBadge}>
                  <View
                    style={[
                      styles.intentDot,
                      {
                        backgroundColor: colors[statusIntentColorKeys[intent]],
                      },
                    ]}
                  />
                  <Text
                    style={[styles.intentText, { color: colors.textSecondary }]}
                  >
                    {intent === 'connected'
                      ? 'Connected'
                      : intent === 'available'
                        ? 'Needs connection'
                        : 'Unavailable'}
                  </Text>
                </View>
              </View>

              <Text
                style={[styles.accountAddress, { color: colors.textSecondary }]}
              >
                {formatAddress(account.address)}
              </Text>
              <Text style={[styles.accountMeta, { color: colors.textMuted }]}>
                Path {account.derivationPath} · Index #{account.derivationIndex}
              </Text>

              {renderStatusPill(account)}
            </TouchableOpacity>
          );
        })}
      </View>

      <LedgerConnectionModal
        visible={connectionModalVisible}
        onClose={handleModalClose}
        onConnected={handleModalConnected}
        onDisconnected={handleModalDisconnected}
        initialDeviceId={selectedAccount?.deviceId}
        title="Connect Ledger"
        description="Connect the Ledger device that controls the selected account."
      />
    </GlassSurface>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      gap: theme.spacing.lg,
    },
    headerRow: {
      flexDirection: 'column',
      alignItems: 'stretch',
      justifyContent: 'space-between',
      gap: theme.spacing.md,
    },
    titleGroup: {
      gap: theme.spacing.xs,
    },
    title: {
      fontSize: 18,
      fontWeight: '600',
    },
    subtitle: {
      fontSize: theme.typography.body.fontSize,
    },
    deviceBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    deviceBannerText: {
      flex: 1,
    },
    deviceBannerTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    deviceBannerSubtitle: {
      fontSize: theme.typography.body.fontSize,
    },
    listContainer: {
      gap: theme.spacing.sm,
    },
    accountCard: {
      borderWidth: 1,
      borderRadius: theme.borderRadius.lg,
      padding: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    accountHeader: {
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    accountLabel: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    accountAddress: {
      fontSize: theme.typography.body.fontSize,
      fontFamily: 'monospace',
    },
    accountMeta: {
      fontSize: theme.typography.body.fontSize,
    },
    statusPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.xs,
      borderRadius: theme.borderRadius.lg,
      alignSelf: 'flex-start',
    },
    statusText: {
      flexShrink: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
    },
    loadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.sm,
    },
    loadingText: {
      fontSize: theme.typography.body.fontSize,
    },
    intentBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    intentDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    intentText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '500',
    },
    emptyContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: theme.spacing.md,
      alignItems: 'center',
      gap: theme.spacing.md,
    },
    emptyTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      textAlign: 'center',
    },
    emptySubtitle: {
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
    },
  });

export default RekeyToLedger;
