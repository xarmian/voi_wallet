import { alertNames } from '@/utils/friendLabel';
import { useCallback, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useActiveAccount } from '@/store/walletStore';
import { useGroupsStore, type GroupRow } from '@/store/groupsStore';
import {
  GroupKeyPendingError,
  GroupMemberUncheckedError,
} from '@/services/messaging/groups/types';
import { MessageFeeChangedError } from '@/services/messaging/types';
import messaging from '@/services/messaging';
import {
  formatMessageFee,
  type MessageFee,
} from '@/components/social/messageFee';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';
import { useChatKeyRegistration } from './useChatKeyRegistration';
import type { KeyCheck } from './ChatKeyBanner';
import { statedReason } from './GroupRoute';

type Quote = Awaited<
  ReturnType<ReturnType<typeof useGroupsStore.getState>['quote']>
>;
type Names = (address: string) => string;

function failure(error: unknown, name: Names) {
  if (error instanceof GroupKeyPendingError)
    return "The group's key update is waiting for confirmation. Try again in a moment. Nothing was sent.";
  if (error instanceof GroupMemberUncheckedError)
    return `${name(error.account)}'s chat key can't be checked on this device. Nothing was sent.`;
  return (
    statedReason(error) ??
    "Couldn't check everyone's chat keys. Check your connection and try again. Nothing was sent."
  );
}
function feeLine({ total, needsUpdate }: Quote) {
  if (needsUpdate)
    return `This message costs ${formatMessageFee(total)}, because the group's key needs an update.`;
}
async function checkOwn(address: string): Promise<KeyCheck> {
  const own = await messaging.getOwnChatKeyStatus(address);
  if (own.kind === 'none' || own.kind === 'waiting') return own.kind;
  if (!own.isReadable) return 'not-here';
  return own.kind === 'current' ? 'ready' : 'out-of-date';
}

export function useGroupComposer(
  row: GroupRow | null,
  ready: boolean,
  name: Names
) {
  const account = useActiveAccount();
  const address = account?.address;
  const group = row?.members ? row.group : undefined;
  const [attempt, setAttempt] = useState(0);
  const version = JSON.stringify([
    attempt,
    row?.changes.at(-1)?.txId,
    row?.keyChanges.at(-1)?.txId,
    address,
    group,
  ]);
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  const registration = useChatKeyRegistration(account, refresh);
  const [sender, setSender] = useState<KeyCheck>('checking');
  const [price, setPrice] = useState<{
    version: string;
    quote?: Quote;
    error?: unknown;
  }>();
  const [exclusions, setExclusions] = useState<{
    address: string;
    group: string;
    leftOut: string[];
  }>();
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!ready || !address || !group) return;
      let active = true;
      focused.current = true;
      setPrice(undefined);
      setSender('checking');
      void checkOwn(address).then(
        (result) => {
          if (active) setSender(result);
        },
        () => {
          if (active) setSender('unavailable');
        }
      );
      void useGroupsStore
        .getState()
        .quote(group)
        .then(
          (quote) => {
            if (!active) return;
            setPrice({ version, quote });
            setExclusions({
              address,
              group,
              leftOut: quote.leftOut.filter((a) => a !== address),
            });
          },
          (error) => {
            if (active) setPrice({ version, error });
          }
        );
      return () => {
        active = false;
        focused.current = false;
      };
    }, [address, group, ready, version])
  );
  const shown = price?.version === version ? price : undefined;
  const quote = shown?.quote;
  const fee: MessageFee = quote?.total ?? (shown ? 'unavailable' : 'checking');
  const feeNote = quote
    ? feeLine(quote)
    : shown && sender === 'ready'
      ? failure(shown.error, name)
      : undefined;
  const send = async (text: string, id?: string): Promise<void | false> => {
    if (!ready || !address || !group || sender !== 'ready' || !focused.current)
      return false;
    if (busy.current) return;
    if (!quote) {
      refresh();
      return false;
    }
    busy.current = true;
    setSending(true);
    const store = useGroupsStore.getState();
    const before = store.groups[group]?.outgoing;
    try {
      if (id) await store.retry(group, id, quote.total);
      else await store.send(group, text, quote.total);
    } catch (error) {
      const current = useGroupsStore.getState();
      if (current.account !== address || !focused.current) return;
      const unsettled = toUnsettledTransactionAlert(error);
      if (unsettled) Alert.alert(unsettled.title, unsettled.message);
      else if (error instanceof MessageFeeChangedError) {
        setPrice((currentPrice) =>
          currentPrice?.version === version
            ? { version, quote: { ...quote, total: error.fee } }
            : currentPrice
        );
        Alert.alert(
          'Message Fee Changed',
          `${error.message} Each message now costs ${formatMessageFee(error.fee)}. Tap it to retry at this fee.`
        );
      } else {
        Alert.alert('Message Failed', alertNames(failure(error, name)));
        refresh();
      }
      if (!id && before === current.groups[group]?.outgoing) return false;
    } finally {
      busy.current = false;
      setSending(false);
    }
  };
  const leftOut =
    exclusions && exclusions.address === address && exclusions.group === group
      ? exclusions.leftOut
      : [];
  return {
    sender,
    registration,
    fee,
    feeNote,
    sending,
    send,
    refresh,
    leftOut,
  };
}
