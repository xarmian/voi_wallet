import React, { useCallback, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { GlassBanner } from '@/components/common/GlassBanner';
import { NFTBackground } from '@/components/common/NFTBackground';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLeaveRoute } from '@/navigation/leaveRoute';
import { Ionicons } from '@/components/common/Ionicons';
import UniversalHeader from '@/components/common/UniversalHeader';
import { useButtonRowStyles } from '@/hooks/useButtonRowStyles';
import { useEnlargedText } from '@/hooks/useEnlargedText';
import { useThemedStyles, useThemeColors } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useCurrentNetwork } from '@/store/networkStore';
import {
  getNetworkConfig,
  isNetworkAvailable,
} from '@/services/network/config';
import {
  ensureActiveNetwork,
  type NetworkGate,
} from '@/services/network/ensureActiveNetwork';
import type { NetworkId } from '@/types/network';
import { redactError } from '@/utils/logRedaction';

/** A network's display name, or its id when the registry doesn't know it. */
function networkName(id: NetworkId): string {
  try {
    return getNetworkConfig(id).name;
  } catch {
    return id;
  }
}

interface NetworkSwitchPromptProps {
  gate: NetworkGate;
  /** The primary action, offered only when the network can be switched to. */
  switchLabel: string;
  /** The way out ("Reject", "Cancel"), always offered. */
  cancelLabel: string;
  onSwitch: () => void;
  onCancel: () => void;
  /** A switch is running: the switch action is disabled meanwhile. */
  switching?: boolean;
  /**
   * Pad the button bar clear of the gesture bar, for a parent that doesn't
   * already keep the bottom safe area.
   */
  padBottom?: boolean;
}

/**
 * Something is for a network that isn't active. One card names both networks
 * (or, for a network the person can't use, how to enable it), with the switch
 * and the way out in the bottom bar. Shown in place of the content it gates.
 */
export function NetworkSwitchPrompt({
  gate,
  switchLabel,
  cancelLabel,
  onSwitch,
  onCancel,
  switching = false,
  padBottom = false,
}: NetworkSwitchPromptProps) {
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  return (
    <>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
      >
        <GlassBanner style={styles.warningContainer}>
          <View style={styles.header}>
            <Ionicons name="alert-circle" size={20} color={colors.warning} />
            <Text style={styles.warningTitle}>
              {networkName(gate.networkId)}
            </Text>
          </View>
          <Text style={styles.warningText}>
            {gate.canSwitch
              ? `This request is for ${networkName(gate.networkId)}; you are on ${networkName(gate.activeNetworkId)}.`
              : `Enable test networks to use ${networkName(gate.networkId)}.`}
          </Text>
          {gate.error && (
            <Text style={[styles.warningText, styles.errorText]}>
              {gate.error}
            </Text>
          )}
        </GlassBanner>
      </ScrollView>
      <View
        style={[
          styles.buttonContainer,
          buttonRow.row,
          padBottom && styles.paddedBottom,
        ]}
      >
        <TouchableOpacity
          style={[
            styles.button,
            buttonRow.button,
            enlarged && styles.buttonEnlarged,
            styles.cancelButton,
          ]}
          onPress={onCancel}
        >
          <Text style={styles.cancelButtonText}>{cancelLabel}</Text>
        </TouchableOpacity>
        {gate.canSwitch && (
          <TouchableOpacity
            style={[
              styles.button,
              buttonRow.button,
              enlarged && styles.buttonEnlarged,
              styles.switchButton,
            ]}
            onPress={onSwitch}
            disabled={switching}
          >
            <Text style={styles.switchButtonText}>{switchLabel}</Text>
          </TouchableOpacity>
        )}
      </View>
    </>
  );
}

/**
 * The gate for a screen opened with a route network: null when the route
 * names no network or the active one; otherwise the prompt's state, and the
 * switch (through ensureActiveNetwork) with its in-flight flag and error.
 */
export function useRouteNetworkGate(
  routeNetworkId: NetworkId | undefined,
  cancelLabel: string
): {
  gate: NetworkGate | null;
  switching: boolean;
  switchNow: () => Promise<void>;
} {
  const activeNetworkId = useCurrentNetwork();
  const [switching, setSwitching] = useState(false);
  const [failure, setFailure] = useState<{
    networkId: NetworkId;
    message: string;
  } | null>(null);
  const gated = !!routeNetworkId && routeNetworkId !== activeNetworkId;

  const switchNow = useCallback(async () => {
    if (!routeNetworkId || switching) return;
    setSwitching(true);
    setFailure(null);
    try {
      await ensureActiveNetwork(routeNetworkId);
    } catch (error) {
      console.warn('Network switch for a screen failed:', redactError(error));
      setFailure({
        networkId: routeNetworkId,
        message: `Couldn't switch to ${networkName(routeNetworkId)}. Try again, or ${
          cancelLabel === 'Reject' ? 'reject the request' : 'go back'
        }.`,
      });
    } finally {
      setSwitching(false);
    }
  }, [routeNetworkId, switching, cancelLabel]);

  const gate: NetworkGate | null = gated
    ? {
        networkId: routeNetworkId,
        activeNetworkId,
        canSwitch: isNetworkAvailable(routeNetworkId),
        ...(failure?.networkId === routeNetworkId && {
          error: failure.message,
        }),
      }
    : null;
  return { gate, switching, switchNow };
}

interface RouteNetworkGateProps {
  /** The network the screen was opened for; undefined means the active one. */
  networkId: NetworkId | undefined;
  /** The screen's title, shown above the prompt. */
  title: string;
  cancelLabel: string;
  /** The way out. Optional: by default leaveRoute (back, or Home). */
  onCancel?: () => void;
  /**
   * Pad the prompt's button bar clear of the gesture bar: for root-stack
   * screens, which have no tab bar beneath them.
   */
  padBottom?: boolean;
  children: React.ReactNode;
}

/**
 * A screen opened for a network that isn't active shows the prompt in place
 * of its content: Switch makes the route network active, after which the
 * content renders on it; the way out leaves without switching.
 */
export function RouteNetworkGate({
  networkId,
  title,
  cancelLabel,
  onCancel,
  padBottom = false,
  children,
}: RouteNetworkGateProps) {
  const styles = useThemedStyles(createStyles);
  const leaveScreen = useLeaveRoute();
  const { gate, switching, switchNow } = useRouteNetworkGate(
    networkId,
    cancelLabel
  );
  if (!gate) return <>{children}</>;
  const leave = onCancel ?? leaveScreen;
  return (
    <NFTBackground>
      <SafeAreaView style={styles.container} edges={['top']}>
        <UniversalHeader
          title={title}
          showBackButton
          onBackPress={leave}
          showAccountSelector={false}
          onAccountSelectorPress={() => {}}
        />
        <NetworkSwitchPrompt
          gate={gate}
          switchLabel="Switch"
          cancelLabel={cancelLabel}
          onSwitch={() => void switchNow()}
          onCancel={leave}
          switching={switching}
          padBottom={padBottom}
        />
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollView: {
      flex: 1,
      padding: 16,
    },
    scrollContent: {
      paddingBottom: theme.spacing.xl + 96,
    },
    warningContainer: {
      borderWidth: 1,
      borderColor: theme.colors.warning + '40',
      marginBottom: theme.spacing.md,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
    },
    warningTitle: {
      fontSize: 16,
      fontWeight: '700',
      color: theme.colors.warning,
      marginLeft: 8,
      flexShrink: 1,
    },
    warningText: { ...theme.typography.bodySmall, color: theme.colors.text },
    errorText: { color: theme.colors.error, marginTop: 8 },
    buttonContainer: {
      flexDirection: 'row',
      rowGap: 8,
      padding: 16,
      paddingTop: 8,
      backgroundColor: theme.glassLevels[3].fill,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
    // Clear of the gesture bar on screens with no tab bar, as the gated
    // screens' own button bars are.
    paddedBottom: {
      paddingBottom: 32,
    },
    button: {
      minHeight: 48,
      borderRadius: theme.borderRadius.lg,
      justifyContent: 'center',
      alignItems: 'center',
      marginHorizontal: 8,
    },
    buttonEnlarged: {
      paddingVertical: 8,
      paddingHorizontal: 8,
    },
    cancelButton: {
      backgroundColor: theme.glassLevels[1].fill,
      borderColor: theme.colors.border,
      borderWidth: 1,
    },
    cancelButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'center',
    },
    switchButton: {
      ...theme.glowShadows.md,
      backgroundColor: theme.colors.primary,
      borderTopColor: theme.colors.buttonHighlight,
      borderTopWidth: 1,
    },
    switchButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
      textAlign: 'center',
    },
  });
