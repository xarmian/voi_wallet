import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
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
import { isNetworkAvailable } from '@/services/network/config';
import {
  ensureActiveNetwork,
  type NetworkGate,
} from '@/services/network/ensureActiveNetwork';
import type { NetworkId } from '@/types/network';
import { redactError } from '@/utils/logRedaction';
import { networkName } from './networkName';

interface NetworkSwitchPromptProps {
  gate: NetworkGate;
  /** The primary action, offered only when the network can be switched to. */
  switchLabel: string;
  /** The way out ("Reject", "Cancel"), always offered. */
  cancelLabel: string;
  onSwitch: () => void;
  onCancel: () => void;
  onStay?: () => void;
  stayLabel?: string;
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
  onStay,
  stayLabel,
  switching = false,
  padBottom = false,
}: NetworkSwitchPromptProps) {
  const styles = useThemedStyles(createStyles);
  const colors = useThemeColors();
  const buttonRow = useButtonRowStyles();
  const enlarged = useEnlargedText();
  const target = networkName(gate.networkId);
  const active = networkName(gate.activeNetworkId);
  let message: string;
  if (onStay) {
    message = gate.canSwitch
      ? `This request is for ${target}. You're on ${active}. Switch to ${target}, or use it on ${active} as it is.`
      : `This request is for ${target}. Enable test networks to use it there, or use it on ${active} as it is.`;
  } else {
    message = gate.canSwitch
      ? `This request is for ${target}; you are on ${active}.`
      : `Enable test networks to use ${target}.`;
  }

  const buttonStyles = onStay
    ? [styles.button, styles.choiceButton]
    : [styles.button, buttonRow.button, enlarged && styles.buttonEnlarged];
  const switchButton = gate.canSwitch && (
    <TouchableOpacity
      style={[...buttonStyles, styles.switchButton]}
      onPress={onSwitch}
      disabled={switching}
    >
      <Text style={styles.switchButtonText}>{switchLabel}</Text>
    </TouchableOpacity>
  );
  const cancelButton = (
    <TouchableOpacity
      style={[...buttonStyles, styles.cancelButton]}
      onPress={onCancel}
    >
      <Text style={styles.cancelButtonText}>{cancelLabel}</Text>
    </TouchableOpacity>
  );

  return (
    <>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
      >
        <GlassBanner
          style={onStay ? styles.choiceContainer : styles.warningContainer}
        >
          <View style={styles.header}>
            <Ionicons
              name={onStay ? 'swap-horizontal' : 'alert-circle'}
              size={20}
              color={onStay ? colors.text : colors.warning}
            />
            <Text style={onStay ? styles.choiceTitle : styles.warningTitle}>
              {target}
            </Text>
          </View>
          <Text style={styles.warningText}>{message}</Text>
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
          onStay ? styles.choiceColumn : buttonRow.row,
          padBottom && styles.paddedBottom,
        ]}
      >
        {onStay ? (
          <>
            {switchButton}
            <TouchableOpacity
              style={[...buttonStyles, styles.stayButton]}
              onPress={onStay}
              disabled={switching}
            >
              <Text style={styles.cancelButtonText}>
                {stayLabel ?? `Use on ${active}`}
              </Text>
            </TouchableOpacity>
            {cancelButton}
          </>
        ) : (
          <>
            {cancelButton}
            {switchButton}
          </>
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
  onStay?: () => void;
  stayLabel?: string;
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
  onStay,
  stayLabel,
  padBottom = false,
  children,
}: RouteNetworkGateProps) {
  const styles = useThemedStyles(createStyles);
  const tabBar = useTabBarLayout();
  const leaveScreen = useLeaveRoute();
  const { gate, switching, switchNow } = useRouteNetworkGate(
    networkId,
    cancelLabel
  );
  if (!gate) return <>{children}</>;
  const leave = onCancel ?? leaveScreen;
  return (
    <NFTBackground>
      <SafeAreaView style={[styles.container, tabBar.aboveBar]} edges={['top']}>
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
          onStay={onStay}
          stayLabel={stayLabel}
          switching={switching}
          padBottom={padBottom}
        />
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) => {
  const card = (borderColor: string) => ({
    borderWidth: 1,
    borderColor,
    marginBottom: theme.spacing.md,
  });
  const title = (color: string) => ({
    fontSize: 16,
    fontWeight: '700' as const,
    color,
    marginLeft: 8,
    flexShrink: 1,
  });
  return StyleSheet.create({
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
    warningContainer: card(theme.colors.warning + '40'),
    choiceContainer: card(theme.colors.border),
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
    },
    warningTitle: title(theme.colors.warning),
    choiceTitle: title(theme.colors.text),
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
    choiceColumn: { flexDirection: 'column' },
    choiceButton: {
      width: '100%',
      marginHorizontal: 0,
      padding: 8,
    },
    stayButton: {
      borderColor: theme.colors.primary,
      borderWidth: 1,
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
      borderColor: theme.colors.glassBorder,
      borderWidth: 1,
    },
    switchButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: theme.colors.buttonText,
      textAlign: 'center',
    },
  });
};
