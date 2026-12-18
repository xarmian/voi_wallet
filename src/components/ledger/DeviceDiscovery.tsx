import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Ionicons } from '@/components/common/Ionicons';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import { GlassSurface } from '@/components/common/GlassSurface';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

import {
  ledgerTransportService,
  LedgerDeviceInfo,
  LedgerPermissionsStatus,
  type DiscoveryRelease,
} from '@/services/ledger/transport';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

export interface DeviceDiscoveryProps {
  selectedDeviceId?: string;
  onSelectDevice?: (device: LedgerDeviceInfo) => void;
  onPermissionsChange?: (status: LedgerPermissionsStatus) => void;
  onError?: (message: string) => void;
  showConnectionStatus?: boolean;
  autoInitialize?: boolean;
}

interface DeviceItemProps {
  device: LedgerDeviceInfo;
  isSelected: boolean;
  isConnected: boolean;
  onPress: (device: LedgerDeviceInfo) => void;
  styles: ReturnType<typeof createStyles>;
}

const DeviceItem = ({
  device,
  isSelected,
  isConnected,
  onPress,
  styles,
}: DeviceItemProps) => {
  // Determine if this is a recently discovered device (within last 30 seconds).
  // The window is relative to the current time, which is NOT a hook dependency:
  // the previous `useMemo(..., [device.lastSeen])` froze the flag so the
  // 30-second window could never expire. Drive it off a coarse ticking clock
  // instead — Date.now() is read in the lazy initializer and the interval
  // callback (both outside render), never in the render body, so the value is a
  // real reactive dependency that decays on its own.
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 10000);
    return () => clearInterval(id);
  }, []);
  const lastSeenTime = new Date(device.lastSeen).getTime();
  const isRecentlyDiscovered = nowTick - lastSeenTime < 30000; // 30 seconds

  // Format last connected/seen info
  const lastConnectionInfo = useMemo(() => {
    if (device.lastConnected) {
      const lastConnected = new Date(device.lastConnected);
      const now = new Date();
      const diffMs = now.getTime() - lastConnected.getTime();
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

      if (diffDays === 0) {
        return 'Connected today';
      } else if (diffDays === 1) {
        return 'Connected yesterday';
      } else if (diffDays < 7) {
        return `Connected ${diffDays} days ago`;
      } else {
        return 'Previously connected';
      }
    }
    return null;
  }, [device.lastConnected]);

  return (
    <GlassSurface level={2} noBlur style={styles.deviceCard}>
      <TouchableOpacity
        style={[styles.deviceRow, isSelected && styles.deviceRowSelected]}
        onPress={() => onPress(device)}
        accessibilityRole="button"
      >
        <View style={styles.deviceInfo}>
          <Text style={styles.deviceName} numberOfLines={1}>
            {device.name || 'Ledger Device'}
          </Text>
          <Text style={styles.deviceMeta} numberOfLines={1}>
            {device.type === 'ble' ? 'Bluetooth' : 'USB'} · {device.id}
          </Text>
          {lastConnectionInfo && (
            <Text style={styles.deviceLastSeen} numberOfLines={1}>
              {lastConnectionInfo}
            </Text>
          )}
        </View>
        <View style={styles.deviceStatusContainer}>
          {isConnected ? (
            <View style={[styles.statusBadge, styles.connectedBadge]}>
              <Text style={styles.connectedBadgeText}>Connected</Text>
            </View>
          ) : isRecentlyDiscovered ? (
            <View style={[styles.statusBadge, styles.availableBadge]}>
              <Text style={styles.availableBadgeText}>Available</Text>
            </View>
          ) : (
            <View style={[styles.statusBadge, styles.rememberedBadge]}>
              <Text style={styles.rememberedBadgeText}>Remembered</Text>
            </View>
          )}
        </View>
      </TouchableOpacity>
    </GlassSurface>
  );
};

export const DeviceDiscovery: React.FC<DeviceDiscoveryProps> = ({
  selectedDeviceId,
  onSelectDevice,
  onPermissionsChange,
  onError,
  showConnectionStatus = true,
  autoInitialize = true,
}) => {
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();

  const [devices, setDevices] = useState<LedgerDeviceInfo[]>(() =>
    ledgerTransportService.getDevices()
  );
  const [permissions, setPermissions] =
    useState<LedgerPermissionsStatus | null>(null);
  const [isInitializing, setIsInitializing] = useState<boolean>(autoInitialize);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // This list's own discovery hold, released once when the list stops.
  const discoveryReleaseRef = useRef<DiscoveryRelease | null>(null);
  const discoveryStartPromiseRef = useRef<Promise<DiscoveryRelease> | null>(
    null
  );

  const handleError = useCallback(
    (message: string) => {
      setErrorMessage(message);
      if (onError) {
        onError(message);
      }
    },
    [onError]
  );

  const ensureDiscoveryActive = useCallback(async () => {
    if (discoveryReleaseRef.current) {
      return;
    }

    if (!discoveryStartPromiseRef.current) {
      discoveryStartPromiseRef.current =
        ledgerTransportService.startDiscovery();

      discoveryStartPromiseRef.current
        .then((release) => {
          discoveryReleaseRef.current = release;
        })
        .catch((error) => {
          console.warn('Failed to start Ledger discovery', error);
        })
        .finally(() => {
          discoveryStartPromiseRef.current = null;
        });
    }

    await discoveryStartPromiseRef.current;
  }, []);

  const stopDiscoverySession = useCallback(() => {
    const stop = () => {
      const release = discoveryReleaseRef.current;
      discoveryReleaseRef.current = null;
      release?.();
    };

    // A pending start is stopped once it settles; a failed start holds
    // nothing, and its error is already reported where it started.
    if (discoveryStartPromiseRef.current) {
      discoveryStartPromiseRef.current.then(stop, () => {});
      return;
    }

    stop();
  }, []);

  const refreshDevicesState = useCallback(() => {
    setDevices([...ledgerTransportService.getDevices()]);
  }, []);

  const registerListeners = useCallback(() => {
    const unsubscribes = [
      ledgerTransportService.on('deviceDiscovered', () =>
        refreshDevicesState()
      ),
      ledgerTransportService.on('deviceUpdated', () => refreshDevicesState()),
      ledgerTransportService.on('deviceRemoved', () => refreshDevicesState()),
      ledgerTransportService.on('connected', () => refreshDevicesState()),
      ledgerTransportService.on('disconnected', () => refreshDevicesState()),
      ledgerTransportService.on('permissions', (status) => {
        setPermissions(status);
        onPermissionsChange?.(status);
      }),
      ledgerTransportService.on('error', (error) => {
        const message = error instanceof Error ? error.message : String(error);
        handleError(message);
      }),
    ];

    return () => {
      unsubscribes.forEach((unsub) => {
        try {
          unsub();
        } catch (error) {
          console.warn('Failed to remove Ledger listener', error);
        }
      });
    };
  }, [handleError, onPermissionsChange, refreshDevicesState]);

  const initializeTransports = useCallback(async () => {
    try {
      setIsInitializing(true);
      await ledgerTransportService.initialize();
      await ensureDiscoveryActive();
      refreshDevicesState();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to initialize Ledger transport';
      handleError(message);
    } finally {
      setIsInitializing(false);
    }
  }, [ensureDiscoveryActive, handleError, refreshDevicesState]);

  useEffect(() => {
    const cleanupListeners = registerListeners();
    if (autoInitialize) {
      initializeTransports();
    }
    return () => {
      cleanupListeners();
      stopDiscoverySession();
    };
  }, [
    autoInitialize,
    initializeTransports,
    registerListeners,
    stopDiscoverySession,
  ]);

  const handleRefresh = useCallback(async () => {
    try {
      setIsRefreshing(true);
      await ledgerTransportService.initialize();
      await ensureDiscoveryActive();
      refreshDevicesState();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Unable to refresh Ledger devices';
      handleError(message);
    } finally {
      setIsRefreshing(false);
    }
  }, [ensureDiscoveryActive, handleError, refreshDevicesState]);

  const emptyMessage = useMemo(() => {
    if (permissions && !permissions.bluetoothAuthorized) {
      return 'Bluetooth permissions are required to discover Ledger devices. Please enable Bluetooth in your device settings.';
    }
    return 'No Ledger devices found. Make sure your device is powered on and the Algorand app is open.';
  }, [permissions]);

  return (
    <View style={styles.container}>
      {(isInitializing || isRefreshing) && devices.length === 0 ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.loadingText}>Scanning for Ledger devices...</Text>
        </View>
      ) : (
        <FlatList
          data={devices}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <DeviceItem
              device={item}
              isSelected={item.id === selectedDeviceId}
              isConnected={showConnectionStatus && item.connected}
              onPress={(device) => onSelectDevice?.(device)}
              styles={styles}
            />
          )}
          contentContainerStyle={
            devices.length === 0 ? styles.emptyListContainer : undefined
          }
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <Ionicons
                name="bluetooth"
                size={28}
                color={colors.primaryDark}
                style={styles.emptyIcon}
              />
              <Text style={styles.emptyStateTitle}>
                No Ledger Devices Detected
              </Text>
              <Text style={styles.emptyStateMessage}>{emptyMessage}</Text>
            </View>
          }
          refreshControl={
            <RefreshControl
              refreshing={isRefreshing}
              onRefresh={handleRefresh}
              tintColor={colors.primary}
            />
          }
        />
      )}

      {errorMessage && (
        <NoticeSurface tone="error" style={styles.errorContainer}>
          <Text style={styles.errorText}>{errorMessage}</Text>
        </NoticeSurface>
      )}
    </View>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { minHeight: 120, flexShrink: 1, width: '100%' },
    loadingContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.xl,
      gap: theme.spacing.md,
    },
    loadingText: {
      color: theme.colors.textSecondary,
      fontSize: theme.typography.body.fontSize,
    },
    emptyListContainer: {
      flexGrow: 1,
      justifyContent: 'center',
      paddingVertical: theme.spacing.xl,
    },
    emptyIcon: {
      padding: theme.spacing.sm,
      borderRadius: theme.borderRadius.lg,
      backgroundColor: theme.colors.primaryLight,
    },
    emptyState: {
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      gap: theme.spacing.sm,
    },
    emptyStateTitle: {
      fontSize: 18,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    emptyStateMessage: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      textAlign: 'center',
      lineHeight: theme.typography.body.lineHeight,
    },
    deviceCard: {
      borderRadius: theme.borderRadius.lg,
      marginHorizontal: theme.spacing.xs,
      marginBottom: theme.spacing.sm,
    },
    deviceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      justifyContent: 'space-between',
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
    },
    deviceRowSelected: {
      borderWidth: 2,
      borderColor: theme.colors.primary,
      backgroundColor: theme.colors.primaryLight,
    },
    deviceInfo: { flexGrow: 1, flexBasis: 130 },
    deviceName: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    deviceMeta: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: 2,
    },
    deviceLastSeen: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      marginTop: 1,
      fontStyle: 'italic',
    },
    deviceStatusContainer: {
      alignItems: 'flex-end',
    },
    statusBadge: {
      paddingVertical: theme.spacing.xs,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.borderRadius.pill,
    },
    connectedBadge: {
      backgroundColor: theme.colors.successLight,
    },
    connectedBadgeText: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.success,
    },
    availableBadge: {
      backgroundColor: theme.colors.primaryLight,
    },
    availableBadgeText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
    },
    rememberedBadge: {
      backgroundColor: theme.colors.disabled,
    },
    rememberedBadgeText: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textMuted,
      fontStyle: 'italic',
    },
    errorContainer: {
      marginTop: theme.spacing.md,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
    },
    errorText: {
      color: theme.colors.error,
      textAlign: 'center',
      fontSize: theme.typography.body.fontSize,
    },
  });

export default DeviceDiscovery;
