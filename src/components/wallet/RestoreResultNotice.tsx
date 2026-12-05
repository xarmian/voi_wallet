/**
 * RestoreResultNotice: the Home banner after a phrase or file restore that
 * involved post-quantum accounts. It lists what was added, offers accounts
 * rekeyed to the restored post-quantum account and the Pera 7.1.0 address
 * (watch only), and shows the background salt scan with its duration. Every
 * offer is added only on the user's tap. Dismissing it stops a running scan.
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@/components/common/Ionicons';
import { GlassCard } from '@/components/common/GlassCard';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import {
  useRestoreNoticeStore,
  type RestoreNotice,
  type RestoreNoticeScan,
} from '@/store/restoreNoticeStore';
import { useWalletStore } from '@/store/walletStore';
import {
  addLegacyWatch,
  addRekeyedOffer,
  addScanHitWatch,
} from '@/services/wallet/postQuantumRestore';
import { cancelBackgroundSaltScans } from '@/services/wallet/postQuantumScan';
import {
  PERA_LEGACY_COULD_NOT_CHECK_COPY,
  PERA_LEGACY_FOUND_COPY,
  PHRASE_POST_QUANTUM_UNAVAILABLE_COPY,
  phrasePartialImportCopy,
  SALT_SCAN_RUNNING_COPY,
} from '@/services/secure/falcon/postQuantum';
import { formatAddress } from '@/utils/address';
import { getNetworkDisplayName } from '@/services/network/config';

const seconds = (ms?: number) =>
  ms === undefined ? '' : ` (${(ms / 1000).toFixed(1)} s)`;

const TITLE: Record<RestoreNotice['source'], string> = {
  phrase: 'Phrase restored',
  file: 'Backup restored',
  rescan: 'Post-quantum scan',
};

const KIND_NAME = {
  standard: 'standard account',
  'post-quantum': 'post-quantum account',
} as const;

function addedLine(notice: RestoreNotice): string | null {
  if (notice.added.length === 0) return null;
  return `Added: ${notice.added.map((a) => KIND_NAME[a.kind]).join(' and ')}.`;
}

function scanLine(scan: RestoreNoticeScan): string {
  switch (scan.state) {
    case 'running':
      return SALT_SCAN_RUNNING_COPY;
    case 'complete':
      return scan.hits.length > 0
        ? `Found ${scan.hits.length} at other post-quantum addresses${seconds(scan.durationMs)}.`
        : `None found at other post-quantum addresses${seconds(scan.durationMs)}.`;
    case 'cancelled':
      return `Check of other post-quantum addresses stopped${seconds(scan.durationMs)}.`;
    default:
      return `Scan incomplete: some post-quantum addresses couldn't be checked${seconds(scan.durationMs)}.${
        scan.hits.length > 0 ? ` Found ${scan.hits.length} so far.` : ''
      }`;
  }
}

const refreshWallet = () => {
  void useWalletStore.getState().refresh();
};

export default function RestoreResultNotice() {
  const styles = useThemedStyles(createStyles);
  const notice = useRestoreNoticeStore((state) => state.notice);
  // Adds in flight, by offer: the button is disabled until its add settles,
  // so a second tap never adds twice. The ref guards taps before a re-render.
  const inFlightRef = useRef(new Set<string>());
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(new Set());
  const run = useCallback((key: string, onPress: () => Promise<boolean>) => {
    if (inFlightRef.current.has(key)) return;
    inFlightRef.current.add(key);
    setInFlight(new Set(inFlightRef.current));
    void onPress()
      .then((ok) => {
        if (ok) refreshWallet();
      })
      .finally(() => {
        inFlightRef.current.delete(key);
        setInFlight(new Set(inFlightRef.current));
      });
  }, []);
  if (!notice) return null;

  const dismiss = () => {
    cancelBackgroundSaltScans();
    useRestoreNoticeStore.getState().dismiss();
  };

  const action = (
    label: string,
    key: string,
    done: boolean,
    onPress: () => Promise<boolean>
  ) => (
    <TouchableOpacity
      style={styles.action}
      disabled={done || inFlight.has(key)}
      onPress={() => run(key, onPress)}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Text style={done ? styles.actionDone : styles.actionText}>
        {done ? 'Added' : label}
      </Text>
    </TouchableOpacity>
  );

  const added = addedLine(notice);
  return (
    <GlassCard
      variant="light"
      style={styles.card}
      testID="home-restore-result-notice"
    >
      <View style={styles.header}>
        <View style={styles.iconContainer}>
          <Ionicons name="shield-checkmark" size={20} style={styles.icon} />
        </View>
        <Text style={styles.title}>{TITLE[notice.source]}</Text>
        <TouchableOpacity
          onPress={dismiss}
          accessibilityRole="button"
          accessibilityLabel="Dismiss restore result"
          hitSlop={8}
        >
          <Ionicons name="close" size={18} style={styles.close} />
        </TouchableOpacity>
      </View>

      {added && <Text style={styles.line}>{added}</Text>}
      {notice.alreadyPresent.length > 0 && (
        <Text style={styles.line}>
          {`Already in this wallet: ${notice.alreadyPresent
            .map((a) => KIND_NAME[a.kind])
            .join(' and ')}.`}
        </Text>
      )}
      {(notice.keyRestored ?? []).map((a) => (
        <Text key={`restored:${a.address}`} style={styles.line}>
          {`Restored the key for the ${KIND_NAME[a.kind]}.`}
        </Text>
      ))}
      {notice.postQuantumFailed && (
        <Text style={styles.line}>
          {phrasePartialImportCopy(notice.postQuantumFailed)}
        </Text>
      )}
      {notice.postQuantumUnavailable && (
        <Text style={styles.line}>{PHRASE_POST_QUANTUM_UNAVAILABLE_COPY}</Text>
      )}

      {notice.rekeyedOffers.map((offer) => (
        <View key={offer.account.address} style={styles.row}>
          <Text style={styles.rowText}>
            {`Rekeyed to the post-quantum account: ${formatAddress(
              offer.account.address
            )} (${offer.account.networkName})${
              offer.state === 'failed' ? ". Couldn't add it." : ''
            }`}
          </Text>
          {action(
            'Add account',
            `rekeyed:${offer.account.address}`,
            offer.state === 'added',
            () => addRekeyedOffer(offer.account)
          )}
        </View>
      ))}

      {notice.legacy?.status === 'state' && (
        <View style={styles.row}>
          <Text style={styles.rowText}>{PERA_LEGACY_FOUND_COPY}</Text>
          {action(
            'Add as watch account',
            'legacy',
            notice.legacy.added,
            addLegacyWatch
          )}
        </View>
      )}
      {notice.legacy?.status === 'lookup-failed' && (
        <Text style={styles.line}>{PERA_LEGACY_COULD_NOT_CHECK_COPY}</Text>
      )}

      {notice.scans.map((scan) => (
        <View key={scan.accountId}>
          <Text style={styles.line}>
            {`${formatAddress(scan.address)}: ${scanLine(scan)}`}
          </Text>
          {scan.hits.map((hit) => (
            <View key={`${hit.networkId}:${hit.address}`} style={styles.row}>
              <Text style={styles.rowText}>
                {`${formatAddress(hit.address)} (salt ${hit.salt}, ${getNetworkDisplayName(hit.networkId)})`}
              </Text>
              {action(
                'Add as watch account',
                `hit:${scan.accountId}:${hit.address}`,
                scan.addedHits.includes(hit.address),
                () => addScanHitWatch(scan.accountId, hit)
              )}
            </View>
          ))}
        </View>
      ))}
    </GlassCard>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    card: {
      marginBottom: theme.spacing.md,
      borderRadius: theme.borderRadius.xl,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: theme.spacing.sm,
    },
    iconContainer: {
      width: 36,
      height: 36,
      borderRadius: theme.borderRadius.md,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: theme.spacing.md,
      backgroundColor: `${theme.colors.primary}20`,
    },
    icon: {
      color: theme.colors.primary,
    },
    title: {
      flex: 1,
      fontSize: theme.typography.body.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
    },
    close: {
      color: theme.colors.textMuted,
    },
    line: {
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.textMuted,
      lineHeight: 18,
      marginTop: theme.spacing.xs,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: theme.spacing.xs,
    },
    rowText: {
      flex: 1,
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.textMuted,
      lineHeight: 18,
    },
    action: {
      marginLeft: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
    },
    actionText: {
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '600',
      color: theme.colors.primary,
    },
    actionDone: {
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.textMuted,
    },
  });
