/**
 * Pieces the Stake and Withdraw screens share: whether the account can sign
 * here, a summary row, the text of a build error, and handing a built group
 * to the signing screen.
 */
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import algosdk from 'algosdk';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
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
import { useCardWordFit } from './useCardWordFit';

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

/**
 * Whether a signed staking group is being sent anywhere in the app. One at a
 * time: every Stake and Withdraw screen, including one opened again while
 * an earlier screen's send is still running, waits for it to end.
 */
let stakingSendInFlight = false;
const sendListeners = new Set<() => void>();
function setStakingSendInFlight(value: boolean): void {
  stakingSendInFlight = value;
  sendListeners.forEach((listener) => listener());
}
function subscribeStakingSend(listener: () => void): () => void {
  sendListeners.add(listener);
  return () => {
    sendListeners.delete(listener);
  };
}
export const isStakingSendInFlight = (): boolean => stakingSendInFlight;

/**
 * Whether every transaction in `transactions` (unsigned, base64) is sent by
 * `address`. Bytes that don't decode count as not sent by it.
 */
function sentBy(transactions: string[], address: string): boolean {
  if (transactions.length === 0) return false;
  try {
    return transactions.every(
      (txn) =>
        algosdk
          .decodeUnsignedTransaction(algosdk.base64ToBytes(txn))
          .sender.toString() === address
    );
  } catch {
    return false;
  }
}

/**
 * Hand `built` to the signing screen as a wallet-built group. Returns false,
 * without navigating, when its registration has lapsed, or when any of its
 * transactions is sent by an account other than `account` (the active
 * account changed after the build): the summary must be built again. When
 * this screen is back in focus without a submitted result (Reject, back, or
 * a failure there), the group handed over is dropped: its registration is
 * released and `onReturn` clears the summary, so the next Continue builds
 * and registers a fresh group. While a signed group is being sent, from
 * this screen or any other, `submitting` is true: the screen keeps Continue
 * and Sign off, and a return to the screen that sent it waits for the send.
 * A send that ends without success while this screen is in focus drops the
 * group then.
 */
export function useSignBuiltGroup(options: {
  account: AccountMetadata | null | undefined;
  title: string;
  onSigned: (result: unknown) => Promise<unknown>;
  onReturn: () => void;
}) {
  const navigation = useNavigation<Nav>();
  const { account, title, onSigned, onReturn } = options;
  const handedOver = useRef<BuiltStakingGroup | null>(null);
  const sending = useRef(false);
  const submitting = useSyncExternalStore(
    subscribeStakingSend,
    isStakingSendInFlight
  );
  const drop = useCallback(() => {
    const built = handedOver.current;
    if (!built) return;
    handedOver.current = null;
    releaseWalletBuiltGroup(built.transactions, built.networkId);
    onReturn();
  }, [onReturn]);
  useFocusEffect(
    useCallback(() => {
      // A send in flight decides what happens to the group when it ends.
      if (sending.current) return;
      drop();
    }, [drop])
  );
  const sign = useCallback(
    (built: BuiltStakingGroup): boolean => {
      if (sending.current || isStakingSendInFlight()) return false;
      if (!account || !isWalletBuiltGroup(built.transactions, built.networkId))
        return false;
      if (!sentBy(built.transactions, account.address)) return false;
      const callbackId = registerNavigationCallbacks({
        onSuccess: async (result) => {
          releaseWalletBuiltGroup(built.transactions, built.networkId);
          sending.current = true;
          setStakingSendInFlight(true);
          let sent = false;
          try {
            sent = (await onSigned(result)) === true;
          } finally {
            sending.current = false;
            setStakingSendInFlight(false);
            // Not sent, and the user is already back here: drop it now.
            if (!sent && navigation.isFocused()) drop();
          }
        },
        onReject: async () => {
          navigation.goBack();
        },
      });
      handedOver.current = built;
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
    [account, title, onSigned, navigation, drop]
  );
  return { sign, submitting };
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
    label: { fontSize: 14, color: theme.colors.textSecondary },
    // A label wider than the row wraps instead of running past it.
    labelWrap: { flexShrink: 1 },
    valueColumn: { flexShrink: 1, alignItems: 'flex-end' },
    // On the label's line it takes the rest of the line; on its own line, all
    // of it. Either way its content stays right-aligned.
    valueColumnWrap: { flexGrow: 1 },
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
