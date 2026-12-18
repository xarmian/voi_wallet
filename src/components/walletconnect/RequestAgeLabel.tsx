import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  RequestCoordinator,
  type RequestRef,
} from '@/services/walletconnect/requestCoordinator';
import { HandledStore } from '@/services/walletconnect/handledStore';
import { describeAge } from '@/services/walletconnect/requestTiming';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';

interface Props {
  requestRef: RequestRef;
  sentAtMs?: number | null;
}

export default function RequestAgeLabel({ requestRef, sentAtMs }: Props) {
  const styles = useThemedStyles(createStyles);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    let mounted = true;
    const interval = setInterval(() => {
      if (mounted) setNowMs(Date.now());
    }, 30_000);
    return () => {
      mounted = false;
      // A review timeout can unmount us inside a timer sweep. Remove the
      // interval after that sweep; the guard stops any intervening tick.
      void Promise.resolve().then(() => clearInterval(interval));
    };
  }, []);

  let firstSeenMs =
    RequestCoordinator.getInstance().describe(requestRef)?.firstSeenMs;
  if (firstSeenMs == null) {
    try {
      firstSeenMs =
        HandledStore.getInstance().firstSeen(requestRef) ?? undefined;
    } catch {
      // The handled store may not have loaded yet; no age is known.
    }
  }
  if (firstSeenMs == null) return null;
  return (
    <View style={styles.badge}>
      <Text testID="request-age-label" style={styles.text}>
        {describeAge({ firstSeenMs, sentAtMs, nowMs })}
      </Text>
    </View>
  );
}
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    badge: {
      alignSelf: 'center',
      backgroundColor: theme.glassLevels[2].fill,
      overflow: 'hidden',
      borderRadius: theme.borderRadius.lg,
      paddingHorizontal: 12,
      paddingVertical: 6,
      marginBottom: 16,
    },
    text: {
      ...theme.typography.body,
      color: theme.colors.textSecondary,
    },
  });
