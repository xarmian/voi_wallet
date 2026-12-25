import { NFTBackground } from '@/components/common/NFTBackground';
import { GlassSurface } from '@/components/common/GlassSurface';
import { Ionicons } from '@/components/common/Ionicons';
import { StatusRegion } from '@/components/common/StatusRegion';
import React from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Theme } from '@/constants/themes';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import type { V1PairingState } from '@/services/walletconnect/v1/types';
import { cardStyles } from './cardStyles';
import {
  PAIRING_CANCEL_LABEL,
  PAIRING_CLOSE_LABEL,
  PAIRING_RETRY_LABEL,
  pairingCopy,
} from './hostCopy';

/** Where a followed link stands, while there is no request to review yet. */
export default function PairingCard({
  state,
  onRetry,
  onClose,
}: {
  state: NonNullable<V1PairingState>;
  onRetry: () => void;
  /** Cancels the pairing, or closes the card of a failed one. */
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { title, message } = pairingCopy(state);
  const failed = state.phase === 'failed';
  return (
    <NFTBackground>
      <SafeAreaView edges={['top', 'bottom']} style={styles.card}>
        <ScrollView contentContainerStyle={styles.body}>
          <StatusRegion message={`${title}. ${message}`} style={styles.region}>
            <GlassSurface level={2} style={styles.summary}>
              {/* Two tiles: Android squares the corners of a view that gets its
                  background later. */}
              {failed ? (
                <View
                  key="failed"
                  style={[
                    styles.icon,
                    { backgroundColor: theme.colors.error + '20' },
                  ]}
                >
                  <Ionicons
                    name="alert-circle"
                    size={48}
                    color={theme.colors.error}
                  />
                </View>
              ) : (
                <View key="connecting" style={styles.icon}>
                  <ActivityIndicator
                    size="large"
                    color={theme.colors.primaryDark}
                  />
                </View>
              )}
              <Text accessibilityRole="header" style={styles.title}>
                {title}
              </Text>
              <Text style={styles.message}>{message}</Text>
            </GlassSurface>
          </StatusRegion>
        </ScrollView>
        {failed && (
          <TouchableOpacity
            accessibilityRole="button"
            style={styles.button}
            onPress={onRetry}
          >
            <Text style={styles.buttonText}>{PAIRING_RETRY_LABEL}</Text>
          </TouchableOpacity>
        )}
        {/* In one place in both phases, so that a second tap on Try again does
            not cancel. */}
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.secondaryButton}
          onPress={onClose}
        >
          <Text style={styles.secondaryButtonText}>
            {failed ? PAIRING_CLOSE_LABEL : PAIRING_CANCEL_LABEL}
          </Text>
        </TouchableOpacity>
      </SafeAreaView>
    </NFTBackground>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    ...cardStyles(theme),
    region: { alignSelf: 'stretch' },
  });
