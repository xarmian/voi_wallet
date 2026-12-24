import { useRef, useState } from 'react';
import {
  useMessagesStore,
  type OlderMessagesRead,
} from '@/store/messagesStore';
import { isReadingHistory } from '@/services/messaging/syncState';
import type { Message } from '@/services/messaging/types';

/** How far back one chat of one account was read. */
interface Paging extends OlderMessagesRead {
  readonly chat: string;
  isReading: boolean;
}

/**
 * Reads a chat's older messages as its list is scrolled up.
 *
 * Showing and hiding the spinner changes the list's height, and then the list
 * reports its end again. That reads on after a read that showed nothing new.
 * After one that was cut short it would repeat a failing request without end,
 * so that one waits until the user scrolls.
 */
export function useOlderMessages(
  userAddress: string | undefined,
  friendAddress: string,
  messages: readonly Message[] | undefined
) {
  const chat = `${userAddress}/${friendAddress}`;
  const pagingRef = useRef<Paging | null>(null);
  const [reading, setReading] = useState<Paging | null>(null);

  const read = async () => {
    if (!userAddress) return;
    if (pagingRef.current?.chat !== chat)
      pagingRef.current = {
        chat,
        hasMore: true,
        isCutShort: false,
        isReading: false,
      };
    const paging = pagingRef.current;
    if (paging.isReading || !paging.hasMore) return;

    paging.isReading = true;
    setReading(paging);
    // Messages sent from here have no round. The first one that has may share
    // it with messages that weren't read. While there may be a gap above it,
    // start at the newest: what is held already is passed over.
    const { syncState, fetchOlderMessages } = useMessagesStore.getState();
    const first = isReadingHistory(syncState)
      ? undefined
      : messages?.find(({ confirmedRound }) => confirmedRound);
    const answer = await fetchOlderMessages(
      userAddress,
      friendAddress,
      paging.beforeRound ?? (first?.confirmedRound && first.confirmedRound + 1)
    );
    Object.assign(paging, answer, { isReading: false });
    setReading((current) => (current === paging ? null : current));
  };
  const isCutShort = () =>
    pagingRef.current?.chat === chat && pagingRef.current.isCutShort;

  return {
    isLoadingMore: reading?.chat === chat,
    onEndReached: () => {
      if (!isCutShort()) void read();
    },
    onScrollBeginDrag: () => {
      if (isCutShort()) void read();
    },
  };
}
