import { useTabBarLayout } from '@/components/navigation/TabBarInsets';
import React from 'react';
import { StyleSheet } from 'react-native';
import { NFTBackground } from '@/components/common/NFTBackground';
import { SafeAreaView } from 'react-native-safe-area-context';
import UniversalHeader from '@/components/common/UniversalHeader';
import { ListEmptyState } from '@/components/common/ListEmptyState';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { useLeaveRoute } from '@/navigation/leaveRoute';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import type { NetworkCapabilities } from '@/types/network';

interface CapabilityGateProps {
  /** The capability the screen needs on the active network. */
  capability: keyof NetworkCapabilities;
  /** The screen's title, shown above the notice. */
  title: string;
  children: React.ReactNode;
}

/**
 * A screen for a feature the active network lacks (Swap on a network without
 * swap) renders nothing of its own: only its title, a way back, and a notice
 * naming the network. The menus hide such screens; this covers any other way
 * in, such as a screen left open behind a switch.
 */
export function CapabilityGate({
  capability,
  title,
  children,
}: CapabilityGateProps) {
  const config = useCurrentNetworkConfig();
  if (config.capabilities[capability]) return <>{children}</>;
  return <CapabilityUnavailable title={title} networkName={config.name} />;
}

function CapabilityUnavailable({
  title,
  networkName,
}: {
  title: string;
  networkName: string;
}) {
  const styles = useThemedStyles(createStyles);
  const tabBar = useTabBarLayout();
  const leave = useLeaveRoute();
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
        <ListEmptyState
          style={styles.notice}
          icon="alert-circle-outline"
          title={`${title} isn't available on ${networkName}`}
          testID="capability-unavailable"
        />
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    notice: { margin: theme.spacing.md },
    container: {
      flex: 1,
    },
  });
