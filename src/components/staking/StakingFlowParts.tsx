/**
 * Pieces the Stake and Withdraw screens share: whether the account can sign
 * here, a summary row, the text of a build error, and handing a built group
 * to the signing screen.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useThemedStyles } from '@/hooks/useThemedStyles';
import { Theme } from '@/constants/themes';
import type { WalletStackParamList } from '@/navigation/AppNavigator';
import { registerNavigationCallbacks } from '@/services/navigation/callbackRegistry';
import { NetworkService } from '@/services/network';
import type { BuiltStakingGroup } from '@/services/reti/groups';
import { loadAccountFunds, type HeldAsset } from '@/services/reti/reads';
import { retiSourceFor } from '@/services/reti/source';
import { SecureKeyManager } from '@/services/secure/keyManager';
import {
  isWalletBuiltGroup,
  releaseWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import type { NetworkId } from '@/types/network';
import type { AccountMetadata, WalletAccount } from '@/types/wallet';
import { signerBlockReason } from './stakeFlow';

type Nav = NativeStackNavigationProp<WalletStackParamList>;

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

/**
 * The account's spendable balance, held assets and the network's minimum
 * fee, for the amount step (display only: a build reads them again).
 */
export function useAccountFunds(
  networkId: NetworkId,
  address: string | undefined
): FundsView | null {
  const key = `${networkId}:${address ?? ''}`;
  const [state, setState] = useState<{ key: string; funds: FundsView } | null>(
    null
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
          });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key, networkId, address]);
  return state?.key === key ? state.funds : null;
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

/**
 * Hand `built` to the signing screen as a wallet-built group. Returns false,
 * without navigating, when its registration has lapsed (the summary must be
 * built again).
 */
export function useSignBuiltGroup(options: {
  account: AccountMetadata | null | undefined;
  title: string;
  onSigned: (result: unknown) => Promise<unknown>;
}) {
  const navigation = useNavigation<Nav>();
  const { account, title, onSigned } = options;
  return useCallback(
    (built: BuiltStakingGroup): boolean => {
      if (!account || !isWalletBuiltGroup(built.transactions, built.networkId))
        return false;
      const callbackId = registerNavigationCallbacks({
        onSuccess: async (result) => {
          releaseWalletBuiltGroup(built.transactions, built.networkId);
          await onSigned(result);
        },
        onReject: async () => {
          navigation.goBack();
        },
      });
      navigation.navigate('UniversalTransactionSigning', {
        transactions: built.transactions,
        // AccountMetadata to the route's legacy type, as the swap does.
        account: account as unknown as WalletAccount,
        title,
        networkId: built.networkId,
        callbackId,
        walletBuiltFees: true,
      });
      return true;
    },
    [account, title, onSigned, navigation]
  );
}

export function SummaryRow({
  label,
  value,
  note,
  tone,
  strong,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: 'warning' | 'error';
  strong?: boolean;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <View
      style={styles.row}
      accessible
      accessibilityLabel={`${label}: ${value}${note ? `, ${note}` : ''}`}
    >
      <Text style={styles.label}>{label}</Text>
      <View style={styles.valueColumn}>
        <Text
          style={[
            styles.value,
            strong && styles.strong,
            tone === 'warning' && styles.warning,
            tone === 'error' && styles.error,
          ]}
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
    label: { fontSize: 14, color: theme.colors.textSecondary },
    valueColumn: { flexShrink: 1, alignItems: 'flex-end' },
    value: {
      fontSize: 14,
      fontWeight: '600',
      color: theme.colors.text,
      textAlign: 'right',
    },
    strong: { fontSize: 16, fontWeight: '700' },
    warning: { color: theme.colors.warning },
    error: { color: theme.colors.error },
    note: {
      fontSize: 12,
      color: theme.colors.textMuted,
      textAlign: 'right',
      marginTop: 2,
    },
  });
