import { columnStyle } from '@/constants/layout';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { GlassButton } from '@/components/common/GlassButton';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { AppModal } from '@/components/common/AppModal';
import { useCoverPaused } from '@/hooks/useCoverPaused';

import DeviceDiscovery from './DeviceDiscovery';
import { DebugLogsModal } from '@/components/debug/DebugLogsModal';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import {
  ledgerTransportService,
  LedgerDeviceInfo,
  LedgerPermissionsStatus,
} from '@/services/ledger/transport';
import { debugLogger } from '@/services/debug/logger';

export interface LedgerConnectionModalProps {
  visible: boolean;
  onClose: () => void;
  onConnected?: (device: LedgerDeviceInfo) => void;
  onDisconnected?: () => void;
  initialDeviceId?: string;
  title?: string;
  description?: string;
  /**
   * Draw over the parent instead of in a native Modal of its own. For a parent
   * that is itself a native Modal: iOS cannot dismiss two nested ones at once
   * and leaves the outer one on screen, over the lock cover. The parent fills
   * the screen and handles the Android back button.
   */
  inline?: boolean;
}

type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'failed';

const LedgerConnectionModal: React.FC<LedgerConnectionModalProps> = ({
  visible,
  onClose,
  onConnected,
  onDisconnected,
  initialDeviceId,
  title = 'Connect Ledger Device',
  description = 'Select your Ledger device to pair with Voi Wallet. Make sure the device is unlocked and the Algorand app is open.',
  inline = false,
}) => {
  const covered = useCoverPaused();
  const colors = useThemeColors();
  const styles = useThemedStyles(createStyles);

  const [selectedDevice, setSelectedDevice] = useState<LedgerDeviceInfo | null>(
    null
  );
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionStatus>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [permissionStatus, setPermissionStatus] =
    useState<LedgerPermissionsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDebugLogs, setShowDebugLogs] = useState<boolean>(false);
  // The modal's own connect: a new connect, hiding the modal or unmounting
  // aborts it, so an abandoned connect does not keep retrying.
  const connectAbortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      connectAbortRef.current?.abort();
    },
    []
  );

  // Close, back and a parent hiding the modal all set visible to false while
  // the modal stays mounted.
  useEffect(() => {
    if (!visible) {
      connectAbortRef.current?.abort();
      connectAbortRef.current = null;
    }
  }, [visible]);

  const connectedDevice = ledgerTransportService.getConnectedDevice();

  // Reset transient status on close / pre-select a device on open, at render
  // time off the tracked previous [visible, initialDeviceId, connectedDevice]
  // tuple — the React-canonical replacement for the old reset/init effect,
  // firing on exactly the same input changes (connectedDevice compared by
  // identity, matching the effect's dep array) without the extra post-paint
  // render pass. This adjusts UI selection + status only; it never initiates a
  // Ledger connection (connectToDevice) or any signing. The live
  // connect/disconnect event subscription stays in its own effect below.
  // prevVisible seeds to false (not the current `visible`) so a first mount with
  // visible already true still runs the open-branch pre-selection, matching the
  // old effect's post-mount behaviour.
  const [prevVisible, setPrevVisible] = useState(false);
  const [prevInitialDeviceId, setPrevInitialDeviceId] =
    useState(initialDeviceId);
  const [prevConnectedDevice, setPrevConnectedDevice] =
    useState(connectedDevice);
  if (
    visible !== prevVisible ||
    initialDeviceId !== prevInitialDeviceId ||
    connectedDevice !== prevConnectedDevice
  ) {
    setPrevVisible(visible);
    setPrevInitialDeviceId(initialDeviceId);
    setPrevConnectedDevice(connectedDevice);
    if (!visible) {
      setConnectionStatus('idle');
      setStatusMessage('');
      setError(null);
    } else if (initialDeviceId) {
      const initial = ledgerTransportService
        .getDevices()
        .find((device) => device.id === initialDeviceId);
      if (initial) {
        setSelectedDevice(initial);
      }
    } else if (connectedDevice) {
      setSelectedDevice(connectedDevice);
      setConnectionStatus('connected');
    }
  }

  useEffect(() => {
    if (!visible) {
      return;
    }

    const unsubConnected = ledgerTransportService.on('connected', (device) => {
      setConnectionStatus('connected');
      setStatusMessage('Connected to Ledger device');
      setSelectedDevice(device);
      setError(null);
      onConnected?.(device);
    });

    const unsubDisconnected = ledgerTransportService.on(
      'disconnected',
      (info) => {
        setConnectionStatus('idle');
        setStatusMessage('Ledger device disconnected');
        onDisconnected?.();

        if (
          selectedDevice &&
          ('id' in info ? info.id === selectedDevice.id : true)
        ) {
          setSelectedDevice(null);
        }
      }
    );

    return () => {
      unsubConnected?.();
      unsubDisconnected?.();
    };
  }, [onConnected, onDisconnected, selectedDevice, visible]);

  const handleDeviceSelect = useCallback((device: LedgerDeviceInfo) => {
    setSelectedDevice(device);
    setError(null);
    if (device.connected) {
      setConnectionStatus('connected');
      setStatusMessage('Device already connected');
    } else {
      setConnectionStatus('idle');
      setStatusMessage('');
    }
  }, []);

  const handlePermissionsChange = useCallback(
    (status: LedgerPermissionsStatus) => {
      setPermissionStatus(status);
    },
    []
  );

  const connectToDevice = useCallback(async () => {
    if (!selectedDevice) {
      return;
    }

    connectAbortRef.current?.abort();
    const abort = new AbortController();
    connectAbortRef.current = abort;

    setConnectionStatus('connecting');
    setStatusMessage('Connecting to Ledger device...');
    setError(null);

    // Add debug entry for connection attempt
    debugLogger.addDebugEntry('Connection attempt started', {
      deviceId: selectedDevice.id,
      deviceName: selectedDevice.name,
      transportType: selectedDevice.type,
    });

    try {
      await ledgerTransportService.connect(selectedDevice.id, {
        transportType: selectedDevice.type,
        signal: abort.signal,
      });
      const refreshedDevice = ledgerTransportService.getConnectedDevice();
      if (refreshedDevice) {
        setConnectionStatus('connected');
        setSelectedDevice(refreshedDevice);
        setStatusMessage('Ledger device connected');
        debugLogger.addDebugEntry('Connection successful', {
          device: refreshedDevice,
        });
        onConnected?.(refreshedDevice);
      } else {
        throw new Error('Ledger device connection lost during initialization');
      }
    } catch (err) {
      // This connect was aborted by a newer one, hiding or unmounting: its
      // 'Connection cancelled' is not a failure to show.
      if (abort.signal.aborted) {
        return;
      }
      setConnectionStatus('failed');
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to connect to Ledger device';
      setStatusMessage('');
      setError(message);
      debugLogger.addDebugEntry('Connection failed', {
        error: message,
        deviceId: selectedDevice.id,
      });
    }
  }, [onConnected, selectedDevice]);

  const disconnectDevice = useCallback(async () => {
    try {
      await ledgerTransportService.disconnect();
      setConnectionStatus('idle');
      setStatusMessage('Device disconnected');
      onDisconnected?.();
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to disconnect Ledger device';
      setError(message);
    }
  }, [onDisconnected]);

  const connectionButtonLabel = useMemo(() => {
    switch (connectionStatus) {
      case 'connecting':
        return 'Connecting...';
      case 'connected':
        return 'Connected';
      case 'failed':
      case 'idle':
      default:
        return 'Connect';
    }
  }, [connectionStatus]);

  const connectionDisabled = useMemo(() => {
    if (!selectedDevice) {
      return true;
    }

    if (connectionStatus === 'connecting') {
      return true;
    }

    if (selectedDevice.connected && connectionStatus === 'connected') {
      return true;
    }

    return false;
  }, [connectionStatus, selectedDevice]);

  const showPermissionWarning = useMemo(() => {
    if (!permissionStatus) {
      return false;
    }
    return !permissionStatus.bluetoothAuthorized;
  }, [permissionStatus]);

  const content = (
    <View style={styles.overlay}>
      <View style={styles.modalContainer}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>

        {showPermissionWarning && (
          <NoticeSurface tone="warning" style={styles.permissionBanner}>
            <Text style={styles.permissionBannerText}>
              Bluetooth permissions are required to discover Ledger devices.
              Please enable Bluetooth for Voi Wallet in your device settings.
            </Text>
          </NoticeSurface>
        )}

        <DeviceDiscovery
          selectedDeviceId={selectedDevice?.id}
          onSelectDevice={handleDeviceSelect}
          onPermissionsChange={handlePermissionsChange}
          onError={setError}
        />

        {statusMessage ? (
          <Text style={styles.statusMessage}>{statusMessage}</Text>
        ) : null}

        {error ? (
          <NoticeSurface tone="error" style={styles.errorContainer}>
            <Text style={styles.errorText}>{error}</Text>
          </NoticeSurface>
        ) : null}

        <View style={styles.buttonRow}>
          <GlassButton
            variant="secondary"
            label="Close"
            style={styles.closeButton}
            onPress={onClose}
          />

          {/*
            <TouchableOpacity
              style={[styles.button, styles.debugButton]}
              onPress={() => setShowDebugLogs(true)}
            >
              <Text style={styles.debugButtonText}>Debug</Text>
            </TouchableOpacity>
            */}

          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={
              selectedDevice?.connected ? 'Disconnect' : connectionButtonLabel
            }
            accessibilityState={{ busy: connectionStatus === 'connecting' }}
            style={[
              styles.button,
              styles.primaryButton,
              connectionDisabled &&
                !selectedDevice?.connected &&
                styles.buttonDisabled,
            ]}
            onPress={
              selectedDevice?.connected ? disconnectDevice : connectToDevice
            }
            disabled={connectionDisabled && !selectedDevice?.connected}
          >
            {connectionStatus === 'connecting' ? (
              <ActivityIndicator
                size="small"
                color={
                  connectionDisabled && !selectedDevice?.connected
                    ? colors.card
                    : colors.buttonText
                }
              />
            ) : (
              <Text
                style={[
                  styles.primaryButtonText,
                  connectionDisabled &&
                    !selectedDevice?.connected && { color: colors.card },
                ]}
              >
                {selectedDevice?.connected
                  ? 'Disconnect'
                  : connectionButtonLabel}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );

  if (inline) {
    if (!visible || covered) return null;
    return (
      <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
        {content}
      </View>
    );
  }

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      {content}

      <DebugLogsModal
        visible={showDebugLogs}
        onClose={() => setShowDebugLogs(false)}
      />
    </AppModal>
  );
};

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    overlay: {
      padding: theme.spacing.md,
      flex: 1,
      backgroundColor: theme.colors.overlay,
      justifyContent: 'center',
    },
    modalContainer: {
      ...columnStyle,
      padding: theme.spacing.md,
      borderWidth: 1,
      borderColor: theme.glassLevels[3].border,
      backgroundColor: theme.colors.modalBackground,
      borderRadius: theme.borderRadius.xl,
      ...theme.shadows.lg,
      maxHeight: '90%',
    },
    title: {
      fontSize: 20,
      fontWeight: '700',
      color: theme.colors.text,
    },
    description: {
      fontSize: theme.typography.body.fontSize,
      color: theme.colors.textSecondary,
      marginTop: theme.spacing.sm,
      marginBottom: theme.spacing.lg,
      lineHeight: theme.typography.body.lineHeight,
    },
    permissionBanner: {
      borderRadius: theme.borderRadius.md,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
    },
    permissionBannerText: {
      color: theme.colors.warning,
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
    },
    statusMessage: {
      marginTop: theme.spacing.md,
      color: theme.colors.textSecondary,
      fontSize: theme.typography.body.fontSize,
    },
    errorContainer: {
      marginTop: theme.spacing.md,
      padding: theme.spacing.md,
      borderRadius: theme.borderRadius.md,
    },
    errorText: {
      color: theme.colors.error,
      fontSize: theme.typography.body.fontSize,
    },
    buttonRow: {
      flexDirection: 'row',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.lg,
    },
    button: {
      flex: 1,
      paddingVertical: theme.spacing.md,
      borderRadius: theme.borderRadius.lg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryButton: {
      minHeight: 48,
      borderColor: theme.colors.glassBorder,
      borderWidth: 1,
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
    },
    primaryButtonText: {
      fontSize: theme.typography.body.fontSize,
      textAlign: 'center',
      color: theme.colors.buttonText,
      fontWeight: '600',
    },
    closeButton: { flex: 1 },
    debugButton: {
      backgroundColor: theme.colors.background,
      borderWidth: 1,
      borderColor: theme.colors.primary,
      flex: 0.7, // Make debug button smaller
    },
    debugButtonText: {
      color: theme.colors.primary,
      fontWeight: '500',
      fontSize: theme.typography.body.fontSize,
    },
    buttonDisabled: {
      backgroundColor: theme.colors.textMuted,
      elevation: 0,
      shadowOpacity: 0,
    },
  });

export default LedgerConnectionModal;
