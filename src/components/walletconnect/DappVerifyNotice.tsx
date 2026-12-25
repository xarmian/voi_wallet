import { GlassSurface } from '@/components/common/GlassSurface';
import { NoticeSurface } from '@/components/common/NoticeSurface';
import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { useTheme } from '@/contexts/ThemeContext';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import type { VerifyVerdict } from '@/services/walletconnect/verifyContext';

interface Props {
  verdict: VerifyVerdict;
  /** The URL the dApp names, already cleaned for display. */
  claimedUrl: string;
  acknowledged: boolean;
  onToggleAcknowledged: () => void;
  /** The review it sits on: the copy names that action. Defaults to connect. */
  action?: 'connect' | 'sign';
}

const COPY = {
  connect: {
    verb: 'Connect',
    scamRisk:
      'A connected dApp can ask you to sign transactions that empty your accounts.',
    acknowledgeLabel: 'Connect to a site reported as a scam anyway',
    acknowledge: 'I understand the risk and want to connect anyway.',
  },
  sign: {
    verb: 'Sign',
    scamRisk: 'Signing a request from this site can empty your accounts.',
    acknowledgeLabel: 'Sign a request from a site reported as a scam anyway',
    acknowledge: 'I understand the risk and want to sign anyway.',
  },
} as const;

const UNNAMED_WEBSITE = 'the website this dApp names';

/**
 * WalletConnect Verify's warning on the connect or signing review: an orange card when
 * the request came from a different website than the dApp names, a red card
 * with an acknowledgement when Verify reports the website as a scam. Where the
 * connection can't verify a website at all, a plain card says so. Draws nothing
 * otherwise. The parent screen owns the acknowledgement and the gate.
 */
export default function DappVerifyNotice({
  verdict,
  claimedUrl,
  acknowledged,
  onToggleAcknowledged,
  action = 'connect',
}: Props) {
  const { theme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const claimed = claimedUrl || UNNAMED_WEBSITE;
  const copy = COPY[action];

  if (verdict.kind === 'unverified') {
    return (
      <GlassSurface level={2} style={styles.unverifiedContainer}>
        <Text style={styles.unverifiedTitle}>Website not verified</Text>
        <Text style={styles.unverifiedBody}>
          {
            "This kind of connection can't prove which website is asking. The name and address are what the site says about itself."
          }
        </Text>
      </GlassSurface>
    );
  }

  if (verdict.kind === 'mismatch') {
    return (
      <NoticeSurface tone="warning" style={styles.mismatchContainer}>
        <Ionicons name="warning" size={24} color={theme.colors.warning} />
        <View style={styles.content}>
          <Text style={styles.mismatchTitle}>{"Website doesn't match"}</Text>
          <Text style={styles.body} selectable>
            {verdict.origin
              ? `This request came from ${verdict.origin}, not ${claimed}. ${copy.verb} only if you expected this.`
              : `WalletConnect couldn't confirm this request came from ${claimed}. ${copy.verb} only if you expected this.`}
          </Text>
        </View>
      </NoticeSurface>
    );
  }

  if (verdict.kind === 'scam') {
    return (
      <NoticeSurface tone="error" style={styles.scamContainer}>
        <View style={styles.scamHeader}>
          <Ionicons name="alert-circle" size={24} color={theme.colors.error} />
          <Text style={styles.scamTitle}>Reported as a scam</Text>
        </View>
        <Text style={styles.body} selectable>
          {`WalletConnect Verify lists ${verdict.origin || claimed} as a known scam or phishing site. ${copy.scamRisk}`}
        </Text>
        <TouchableOpacity
          style={styles.acknowledgeRow}
          onPress={onToggleAcknowledged}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: acknowledged }}
          accessibilityLabel={copy.acknowledgeLabel}
          activeOpacity={0.7}
        >
          <Ionicons
            name={acknowledged ? 'checkbox' : 'square-outline'}
            size={24}
            color={theme.colors.error}
          />
          <Text style={styles.acknowledgeText}>{copy.acknowledge}</Text>
        </TouchableOpacity>
      </NoticeSurface>
    );
  }

  return null;
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    unverifiedContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 16,
    },
    unverifiedTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginBottom: 4,
    },
    unverifiedBody: {
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
      color: theme.colors.textSecondary,
    },
    mismatchContainer: {
      flexDirection: 'row',
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 16,
    },
    content: {
      flex: 1,
      marginLeft: 12,
    },
    mismatchTitle: {
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.warning,
      marginBottom: 4,
    },
    body: {
      fontSize: theme.typography.body.fontSize,
      lineHeight: theme.typography.body.lineHeight,
      color: theme.colors.text,
    },
    scamContainer: {
      borderRadius: theme.borderRadius.xl,
      padding: 16,
      marginBottom: 16,
    },
    scamHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 12,
    },
    scamTitle: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '700',
      color: theme.colors.error,
      marginLeft: 10,
    },
    acknowledgeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 12,
      paddingTop: 12,
      borderTopWidth: 1,
      borderTopColor: theme.colors.error + '40',
      minHeight: 48,
    },
    acknowledgeText: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      marginLeft: 10,
      lineHeight: theme.typography.body.lineHeight,
    },
  });
