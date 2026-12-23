/**
 * Publishing the account's chat key from a screen: build the group, have it
 * reviewed and signed, send it once, and record the key as registered only
 * when the group is confirmed on chain.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';
import { Alert } from 'react-native';
import algosdk from 'algosdk';
import { useNavigation } from '@react-navigation/native';
import { create } from 'zustand';
import {
  isGroupSendInFlight,
  useSignBuiltGroup,
} from '@/components/signing/useSignBuiltGroup';
import {
  FLOW_LAPSE_TITLE,
  FLOW_WITHHELD_BEFORE_SEND_MESSAGE,
  flowLapsedSince,
} from '@/services/auth/flowLapse';
import MessagingService from '@/services/messaging';
import { MessagingKeyUnavailableError } from '@/services/messaging/keyRegistry';
import {
  assertSignedRegistration,
  confirmPendingRegistration,
  dropPendingRegistration,
  holdPendingRegistration,
  type BuiltRegistration,
  type PendingRegistration,
  type PreparedRegistration,
} from '@/services/messaging/registration';
import { RegistrationPendingError } from '@/services/messaging/types';
import type { CallbackNavigation } from '@/services/navigation/callbackRegistry';
import { NetworkService } from '@/services/network';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { releaseWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { useMessagesStore } from '@/store/messagesStore';
import {
  TransactionExpiredError,
  TransactionRejectedError,
} from '@/types/network';
import type { AccountMetadata } from '@/types/wallet';
import { formatAddress } from '@/utils/address';
import {
  PENDING_TRANSACTION_ALERT,
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import { redactError } from '@/utils/logRedaction';
import { showOutcomeToast } from '@/utils/outcomeToast';

const FAILED_TITLE = "Chat key wasn't published";
const UNAVAILABLE_MESSAGE =
  "Couldn't check your chat key. Check your connection and try again. Nothing was signed.";

/** Whether a registration is being built, on any screen. One at a time. */
const usePreparing = create<boolean>()(() => false);

const textOf = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Nothing was sent.';

const titleOf = (error: unknown) =>
  error instanceof RegistrationPendingError
    ? 'Waiting for confirmation'
    : FAILED_TITLE;

const release = ({ transactions, networkId }: BuiltRegistration) =>
  releaseWalletBuiltGroup(transactions, networkId);

/**
 * Send a signed registration, and say how it ended. Until it is confirmed, or
 * certain not to land, it is held as pending and no other one can be sent.
 */
async function sendRegistration(
  result: unknown,
  built: BuiltRegistration
): Promise<'confirmed' | 'pending' | 'failed'> {
  const { account, networkId } = built;
  let pending: PendingRegistration | undefined;
  let isSubmitted = false;
  let sent: { txId: string; confirmed: boolean };
  const fail = (message: string, title = FAILED_TITLE) => {
    if (pending) dropPendingRegistration(pending);
    Alert.alert(title, message);
    return 'failed' as const;
  };
  try {
    const { signedTransactions: slots, lapseEpoch } = (result ?? {}) as {
      signedTransactions?: (string | Uint8Array | null)[];
      lapseEpoch?: number;
    };
    const signed = (slots ?? []).map((slot) => {
      if (!slot)
        throw new Error(
          'The wallet declined to sign part of this group. Nothing was sent.'
        );
      return typeof slot === 'string' ? algosdk.base64ToBytes(slot) : slot;
    });
    assertSignedRegistration(built, signed);
    const network = NetworkService.getInstance(networkId);
    pending = holdPendingRegistration(built);
    // Nothing waits between these checks and the submit call.
    if (flowLapsedSince(lapseEpoch))
      return fail(FLOW_WITHHELD_BEFORE_SEND_MESSAGE, FLOW_LAPSE_TITLE);
    assertActiveNetwork(networkId);
    isSubmitted = true;
    sent = await network.submitTransaction(signed);
  } catch (error) {
    console.error('Failed to publish the chat key:', redactError(error));
    if (!isSubmitted) return fail(textOf(error), titleOf(error));
    if (
      error instanceof TransactionRejectedError ||
      error instanceof TransactionExpiredError
    )
      return fail(toErrorAlert(error).message);
    // Any other error can't say that it won't land.
    const { title, message } =
      toUnsettledTransactionAlert(error) ?? PENDING_TRANSACTION_ALERT;
    Alert.alert(title, message);
    return 'pending';
  }
  if (!sent.confirmed) {
    const { title, message } = PENDING_TRANSACTION_ALERT;
    Alert.alert(title, message);
    return 'pending';
  }
  confirmPendingRegistration(pending, sent.txId);
  useMessagesStore.getState().recordKeyRegistration(account);
  showOutcomeToast({
    type: 'success',
    text1: 'Chat key published',
    // Another account may be active by now.
    text2: `Account ${formatAddress(account)}`,
    visibilityTime: 4500,
    position: 'top',
  });
  return 'confirmed';
}

/** Resolves true when the user goes on without the previous key. */
const confirmLoss = (carriesPrevious: boolean) =>
  new Promise<boolean>((resolve) =>
    Alert.alert(
      'Older messages',
      "This device doesn't have your previous chat key. After you update, messages sent to the old key can't be read here." +
        (carriesPrevious
          ? "\n\nAnyone with this account's signing key will be able to read the earlier messages that this device can."
          : ''),
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Continue', onPress: () => resolve(true) },
      ]
    )
  );

const nothingToClear = () => {};

/**
 * @param refresh - Checks again whether the account is registered, and goes on
 *   from there. It also runs when the screen comes back into focus.
 * @returns `start`, for the Enable button, and `isBusy` while a registration
 *   is being built or a signed group sent, from any screen
 */
export function useChatKeyRegistration(
  account: AccountMetadata | null | undefined,
  refresh: () => void
) {
  const navigation = useNavigation();
  const isPreparing = usePreparing();
  // What the screen shows now, or undefined once it is gone.
  const shown = useRef<{ address?: string; refresh: () => void }>(undefined);
  useLayoutEffect(() => {
    shown.current = { address: account?.address, refresh };
    return () => {
      shown.current = undefined;
    };
  }, [account?.address, refresh]);

  const onSigned = useCallback(
    async (
      result: unknown,
      built: BuiltRegistration,
      review?: CallbackNavigation
    ) => {
      const outcome = await sendRegistration(result, built);
      // The screen checks again when it is back in focus. The user may have
      // come back to it already.
      if (!review?.goBack() && navigation.isFocused()) shown.current?.refresh();
      if (outcome === 'confirmed')
        void MessagingService.waitForRegistration(built).then(() => {
          // Until now the screen may have shown that it is waiting.
          if (
            shown.current?.address === built.account &&
            navigation.isFocused()
          )
            shown.current.refresh();
          return useMessagesStore.getState().fetchAllThreads(built.account);
        });
      return outcome !== 'failed';
    },
    [navigation]
  );
  const { sign, submitting } = useSignBuiltGroup({
    account,
    title: 'Publish chat key',
    onSigned,
    onReturn: nothingToClear,
  });

  const start = useCallback(async () => {
    const address = account?.address;
    if (!address || usePreparing.getState() || isGroupSendInFlight()) return;
    const isStillHere = () =>
      shown.current?.address === address && navigation.isFocused();

    let prepared: PreparedRegistration;
    usePreparing.setState(true);
    try {
      prepared = await MessagingService.prepareRegistration(address);
    } catch (error) {
      console.error('Failed to prepare the chat key:', redactError(error));
      if (!isStillHere()) return;
      if (error instanceof RegistrationPendingError) shown.current?.refresh();
      Alert.alert(
        titleOf(error),
        error instanceof MessagingKeyUnavailableError
          ? UNAVAILABLE_MESSAGE
          : textOf(error)
      );
      return;
    } finally {
      usePreparing.setState(false);
    }

    if (prepared.kind === 'registered') {
      useMessagesStore.getState().recordKeyRegistration(address);
      if (isStillHere()) shown.current?.refresh();
      return;
    }
    const { built, losesPrevious, carriesPrevious } = prepared;
    const goesOn =
      isStillHere() &&
      (!losesPrevious || (await confirmLoss(carriesPrevious))) &&
      isStillHere();
    if (goesOn && sign(built)) return;
    release(built);
    // The time to review it ran out while the question was open.
    if (goesOn)
      Alert.alert(
        FAILED_TITLE,
        "The review couldn't be opened. Nothing was signed. Try again."
      );
  }, [account?.address, navigation, sign]);

  return { start, isBusy: isPreparing || submitting };
}
