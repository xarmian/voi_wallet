/**
 * Handing a group the wallet built to the signing screen, and sending one
 * signed group at a time.
 */
import { useCallback, useRef, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';
import algosdk from 'algosdk';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '@/navigation/AppNavigator';
import {
  registerNavigationCallbacks,
  type CallbackNavigation,
} from '@/services/navigation/callbackRegistry';
import {
  isWalletBuiltGroup,
  releaseWalletBuiltGroup,
} from '@/services/transactions/walletBuiltGroups';
import type { NetworkId } from '@/types/network';
import type { AccountMetadata, WalletAccount } from '@/types/wallet';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** A group its builder registered with `registerWalletBuiltGroup`. */
export interface BuiltGroup {
  networkId: NetworkId;
  /** The unsigned transactions, base64, in group order. */
  transactions: string[];
}

/**
 * Whether a signed group is being sent anywhere in the app. One at a time:
 * every screen that hands one over, including one opened again while an
 * earlier screen's send is still running, waits for it to end.
 */
let groupSendInFlight = false;
const sendListeners = new Set<() => void>();
function setGroupSendInFlight(value: boolean): void {
  groupSendInFlight = value;
  sendListeners.forEach((listener) => listener());
}
function subscribeGroupSend(listener: () => void): () => void {
  sendListeners.add(listener);
  return () => {
    sendListeners.delete(listener);
  };
}
export const isGroupSendInFlight = (): boolean => groupSendInFlight;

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
 * account changed after the build): the group must be built again. When this
 * screen is back in focus without a submitted result (Reject, back, or a
 * failure there), the group handed over is dropped: its registration is
 * released and `onReturn` clears what the screen shows of it, so the next one
 * is built and registered afresh. While a signed group is being sent, from
 * this screen or any other, `submitting` is true: the screen keeps building
 * and signing off, and a return to the screen that sent it waits for the send.
 * A send that ends without success while this screen is in focus drops the
 * group then.
 */
export function useSignBuiltGroup<Group extends BuiltGroup>(options: {
  account: AccountMetadata | null | undefined;
  title: string;
  /** Sends the signed group. `review` goes back from the signing screen. */
  onSigned: (
    result: unknown,
    built: Group,
    review?: CallbackNavigation
  ) => Promise<unknown>;
  onReturn: () => void;
}) {
  const navigation = useNavigation<Nav>();
  const { account, title, onSigned, onReturn } = options;
  const handedOver = useRef<BuiltGroup | null>(null);
  const sending = useRef(false);
  const submitting = useSyncExternalStore(
    subscribeGroupSend,
    isGroupSendInFlight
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
    (built: Group): boolean => {
      if (sending.current || isGroupSendInFlight()) return false;
      if (!account || !isWalletBuiltGroup(built.transactions, built.networkId))
        return false;
      if (!sentBy(built.transactions, account.address)) return false;
      const callbackId = registerNavigationCallbacks({
        onSuccess: async (result, review) => {
          releaseWalletBuiltGroup(built.transactions, built.networkId);
          // Another review may have finished signing while this one was open.
          if (isGroupSendInFlight()) {
            if (!sending.current) {
              Alert.alert(
                title,
                'Another transaction is being sent. Try again.'
              );
              review?.goBack();
            }
            return;
          }
          sending.current = true;
          setGroupSendInFlight(true);
          let sent = false;
          try {
            sent = (await onSigned(result, built, review)) === true;
          } finally {
            sending.current = false;
            setGroupSendInFlight(false);
            // Not sent, and the user is already back here: drop it now.
            if (!sent && navigation.isFocused()) drop();
          }
        },
        onReject: async (review) => {
          // The signing screen may be in an outer stack, where this screen's
          // own navigation would remove this screen instead.
          (review ?? navigation).goBack();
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
