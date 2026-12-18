/**
 * Pieces the Stake and Withdraw screens share: whether the account can sign
 * here, a summary row, and the text of a build error.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import { NetworkService } from '@/services/network';
import { loadAccountFunds, type HeldAsset } from '@/services/reti/reads';
import { retiSourceFor } from '@/services/reti/source';
import { SecureKeyManager } from '@/services/secure/keyManager';
import type { NetworkId } from '@/types/network';
import type { AccountMetadata } from '@/types/wallet';
import { signerBlockReason } from './stakeFlow';
import { useCardWordFit } from './useCardWordFit';

export interface SignerCheck {
  checked: boolean;
  /** Why this account can't sign here; null when it can. */
  reason: string | null;
  /** It signs with a post-quantum (Falcon) key. */
  postQuantum: boolean;
}

/** Whether the account can sign a staking group on `networkId`. */
export function useSignerCheck(
  networkId: NetworkId,
  account: AccountMetadata | null | undefined
): SignerCheck {
  const address = account?.address;
  const type = account?.type;
  const key = `${networkId}:${address ?? ''}`;
  const [state, setState] = useState<{
    key: string;
    reason: string | null;
    postQuantum: boolean;
  } | null>(null);
  useEffect(() => {
    if (!address) return;
    let live = true;
    SecureKeyManager.resolveSigningRoute(address, networkId)
      .then((route) => {
        if (live)
          setState({
            key,
            reason: signerBlockReason(type, route),
            postQuantum: route.kind === 'falcon',
          });
      })
      .catch(() => {
        if (live)
          setState({
            key,
            reason: "Couldn't tell how this account signs. Try again.",
            postQuantum: false,
          });
      });
    return () => {
      live = false;
    };
  }, [key, address, networkId, type]);
  if (!address)
    return {
      checked: true,
      reason: 'No account selected.',
      postQuantum: false,
    };
  return state?.key === key
    ? { checked: true, reason: state.reason, postQuantum: state.postQuantum }
    : { checked: false, reason: null, postQuantum: false };
}

export interface FundsView {
  spendable: bigint;
  held: HeldAsset[];
  minFee: bigint;
}

export interface AccountFundsState {
  /** Null while unknown: being read, or the read failed. */
  funds: FundsView | null;
  /** The last read failed; `retry` reads again. */
  failed: boolean;
  retry: () => void;
}

/**
 * The account's spendable balance, held assets and the network's minimum
 * fee, for the amount step (display only: a build reads them again). Read
 * again on `retry` and each time the screen comes back into focus.
 */
export function useAccountFunds(
  networkId: NetworkId,
  address: string | undefined
): AccountFundsState {
  const key = `${networkId}:${address ?? ''}`;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    key: string;
    funds: FundsView | null;
    failed: boolean;
  } | null>(null);
  const retry = useCallback(() => {
    // A failed read shows as being read again, not as failed.
    setState((s) => (s?.failed ? null : s));
    setAttempt((n) => n + 1);
  }, []);
  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current) retry();
      focusedBefore.current = true;
    }, [retry])
  );
  useEffect(() => {
    const source = retiSourceFor(networkId);
    if (!address || !source) return;
    let live = true;
    Promise.all([
      loadAccountFunds(source, address),
      NetworkService.getInstance(networkId).getSuggestedParams(),
    ])
      .then(([funds, params]) => {
        if (live)
          setState({
            key,
            funds: { ...funds, minFee: BigInt(params.minFee) },
            failed: false,
          });
      })
      .catch(() => {
        if (live) setState({ key, funds: null, failed: true });
      });
    return () => {
      live = false;
    };
  }, [key, networkId, address, attempt]);
  const mine = state?.key === key ? state : null;
  return { funds: mine?.funds ?? null, failed: mine?.failed ?? false, retry };
}

/** A build error as shown: its message, and that nothing was signed. */
export function buildErrorText(error: unknown): string {
  const message =
    error instanceof Error && error.message
      ? error.message
      : "Couldn't prepare this.";
  return /nothing was signed/i.test(message)
    ? message
    : `${message} Nothing was signed.`;
}

export function SummaryRow({
  label,
  value,
  note,
  tone,
  strong,
  valueLines,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: 'warning' | 'error';
  strong?: boolean;
  /** Line limit of the value, at the default text size and below only. */
  valueLines?: number;
}) {
  const styles = useThemedStyles(createStyles);
  const wordFit = useCardWordFit();
  // Above the default text size the row wraps: a value that doesn't fit
  // beside its label moves to its own line, right-aligned, and wraps at
  // words (unwrapped, the label kept its width and the value was squeezed
  // to one character per line). Not at the default size: whether the value
  // column fits counts the note's width too, so a long note would move a
  // value that fits beside its label onto a line of its own.
  const grown = useWindowDimensions().fontScale > 1;
  return (
    <View
      style={[styles.row, grown && styles.rowWrap]}
      accessible
      accessibilityLabel={`${label}: ${value}${note ? `, ${note}` : ''}`}
    >
      <Text style={[styles.label, grown && styles.labelWrap]}>{label}</Text>
      <View style={[styles.valueColumn, grown && styles.valueColumnWrap]}>
        <Text
          style={[
            styles.value,
            strong && styles.strong,
            tone === 'warning' && styles.warning,
            tone === 'error' && styles.error,
          ]}
          numberOfLines={grown ? undefined : valueLines}
          maxFontSizeMultiplier={wordFit(value, strong ? 16 : 14)}
        >
          {value}
        </Text>
        {note ? <Text style={styles.note}>{note}</Text> : null}
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      paddingVertical: 6,
      gap: 12,
    },
    // The wrapped value sits close under its label, not a row's gap away.
    rowWrap: { flexWrap: 'wrap', rowGap: 2 },
    label: {
      fontSize: theme.typography.bodySmall.fontSize,
      color: theme.colors.textSecondary,
    },
    // A label wider than the row wraps instead of running past it.
    labelWrap: { flexShrink: 1 },
    valueColumn: { flexShrink: 1, alignItems: 'flex-end' },
    // On the label's line it takes the rest of the line; on its own line, all
    // of it. Either way its content stays right-aligned.
    valueColumnWrap: { flexGrow: 1 },
    value: {
      fontSize: theme.typography.bodySmall.fontSize,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'right',
    },
    strong: {
      ...theme.typography.body,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    warning: { color: theme.colors.warning },
    error: { color: theme.colors.error },
    note: {
      ...theme.typography.body,
      color: theme.colors.textSecondary,
      textAlign: 'right',
      marginTop: 2,
    },
  });
