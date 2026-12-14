import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Alert } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import Toast from 'react-native-toast-message';
import algosdk from 'algosdk';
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
import {
  buildGroupCreation,
  GroupMemberError,
  waitForCreation,
  type BuiltGroupCreation,
} from '@/services/messaging/groups/create';
import {
  pendingCreations,
  type PendingCreation,
} from '@/services/messaging/groups/session';
import { updateAccountGroups } from '@/services/messaging/groups/storage';
import { NetworkService } from '@/services/network';
import { assertActiveNetwork } from '@/services/network/activeNetwork';
import { AppLockSignal } from '@/services/secure/appLockState';
import { assertSignedGroup } from '@/services/transactions/groupAssembly';
import { releaseWalletBuiltGroup } from '@/services/transactions/walletBuiltGroups';
import { useGroupsStore } from '@/store/groupsStore';
import { useWalletStore } from '@/store/walletStore';
import {
  TransactionRejectedError,
  TransactionExpiredError,
} from '@/types/network';
import type { AccountMetadata } from '@/types/wallet';
import { formatAddress } from '@/utils/address';
import {
  PENDING_TRANSACTION_ALERT,
  toErrorAlert,
  toUnsettledTransactionAlert,
} from '@/utils/errorMapping';
import type { GroupNavigation } from './GroupRoute';

const failed = "Group wasn't created";
const usePreparing = create<boolean>()(() => false);
const onReturn = () => {};
const reason = (error: unknown) =>
  error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Nothing was sent.';

async function submitCreation(result: unknown, built: BuiltGroupCreation) {
  const { account, group, lastValid, networkId } = built;
  const hold: PendingCreation = { group, lastValid };
  let submitted = false;
  function fail(message: string, title = failed) {
    if (pendingCreations.get(account) === hold)
      pendingCreations.delete(account);
    Alert.alert(title, message);
    return 'failed' as const;
  }
  try {
    const { signedTransactions, lapseEpoch } = (result ?? {}) as {
      signedTransactions?: (Uint8Array | string | null)[];
      lapseEpoch?: number;
    };
    const signed = (signedTransactions ?? []).map((slot) => {
      if (!slot)
        throw Error(
          'The wallet declined to sign part of this group. Nothing was sent.'
        );
      return typeof slot === 'string' ? algosdk.base64ToBytes(slot) : slot;
    });
    assertSignedGroup(
      built,
      signed,
      'The signed group transactions differ from the ones you reviewed. Nothing was sent.'
    );
    if (pendingCreations.has(account))
      return fail('Your last group is still being confirmed.');
    const network = NetworkService.getInstance(networkId);
    pendingCreations.set(account, hold);
    await updateAccountGroups(account, (data) => {
      data.discovered = false;
    });
    if (
      flowLapsedSince(lapseEpoch) ||
      !AppLockSignal.isUnlocked() ||
      pendingCreations.get(account) !== hold
    )
      return fail(FLOW_WITHHELD_BEFORE_SEND_MESSAGE, FLOW_LAPSE_TITLE);
    assertActiveNetwork(networkId);
    submitted = true;
    const sent = await network.submitTransaction(signed);
    hold.txId = sent.txId;
    if (sent.confirmed) {
      Toast.show({
        type: 'success',
        text1: 'Group created',
        text2: `Account ${formatAddress(account)}`,
        visibilityTime: 4500,
        position: 'top',
      });
      return sent;
    }
  } catch (error) {
    if (!submitted) return fail(reason(error));
    if (
      error instanceof TransactionRejectedError ||
      error instanceof TransactionExpiredError
    )
      return fail(toErrorAlert(error).message);
    const { title, message } =
      toUnsettledTransactionAlert(error) ?? PENDING_TRANSACTION_ALERT;
    Alert.alert(title, message);
    return 'pending' as const;
  }
  Alert.alert(
    PENDING_TRANSACTION_ALERT.title,
    PENDING_TRANSACTION_ALERT.message
  );
  return 'pending' as const;
}

export function useGroupCreation(
  account: AccountMetadata,
  memberFailed: (error: GroupMemberError) => void
) {
  const navigation = useNavigation<GroupNavigation>();
  const address = account.address;
  const preparing = usePreparing();
  const mounted = useRef(false);
  const canceled = useRef(false);
  const [opening, setOpening] = useState(false);
  const [destination, setDestination] = useState<{ group?: string }>();
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = useCallback(() => {
    const wallet = useWalletStore.getState().wallet;
    return (
      mounted.current &&
      AppLockSignal.isUnlocked() &&
      wallet?.accounts.find((a) => a.id === wallet.activeAccountId)?.address ===
        address
    );
  }, [address]);
  // Let the details step release its back gesture before replacing this route.
  useEffect(() => {
    if (!destination || !current() || !navigation.isFocused()) return;
    if (destination.group)
      navigation.replace('GroupChat', { groupAddress: destination.group });
    else navigation.popTo('MessagesInbox');
  }, [destination, current, navigation]);
  async function open(built: BuiltGroupCreation, txId: string) {
    const here = () => current() && navigation.isFocused();
    setOpening(true);
    await waitForCreation(built, txId);
    if (here()) {
      await useGroupsStore.getState().refresh();
      if (here()) {
        const store = useGroupsStore.getState();
        setDestination(
          store.account === address && store.groups[built.group]
            ? { group: built.group }
            : {}
        );
      }
    }
    if (mounted.current) setOpening(false);
  }
  const { sign, submitting } = useSignBuiltGroup<BuiltGroupCreation>({
    account,
    title: 'Create group',
    onReturn,
    async onSigned(result, built, review) {
      const outcome = await submitCreation(result, built);
      // The review is spent, also after a lock or an account switch.
      review?.goBack();
      if (outcome === 'failed') return false;
      if (current()) {
        if (outcome === 'pending') setDestination({});
        // Not awaited: no other group can be sent until this callback ends.
        else void open(built, outcome.txId);
      }
      return true;
    },
  });
  async function start(
    draft: Omit<Parameters<typeof buildGroupCreation>[0], 'account'>
  ) {
    const here = () => !canceled.current && current() && navigation.isFocused();
    if (
      !current() ||
      !navigation.isFocused() ||
      usePreparing.getState() ||
      isGroupSendInFlight() ||
      pendingCreations.has(address)
    )
      return;
    canceled.current = false;
    usePreparing.setState(true);
    try {
      const built = await buildGroupCreation({ account: address, ...draft });
      if (here() && !pendingCreations.has(address) && sign(built)) return;
      releaseWalletBuiltGroup(built.transactions, built.networkId);
      if (here())
        Alert.alert(
          failed,
          "The review couldn't be opened. Nothing was signed. Try again."
        );
    } catch (error) {
      if (!here()) return;
      if (error instanceof GroupMemberError) memberFailed(error);
      else Alert.alert(failed, reason(error));
    } finally {
      usePreparing.setState(false);
    }
  }
  return {
    start,
    cancelBuild: () => {
      canceled.current = true;
    },
    leaving: !!destination,
    opening,
    busy: preparing || submitting || opening,
  };
}
