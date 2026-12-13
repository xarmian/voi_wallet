import { useCallback, useEffect, useRef } from 'react';
import {
  chatKeyStateOf,
  readChatKeyRecords,
  type ChatKeyRecords,
} from '@/services/messaging/chatKeyRecords';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import { useIsMessagingEnabled } from '@/store/experimentalStore';
import { useIsSignerMode } from '@/store/remoteSignerStore';
import { useWalletStore } from '@/store/walletStore';
import type { NetworkId } from '@/types/network';

/**
 * Whether to offer an update of `account`'s chat key after a rekey. Its
 * registrations are read when the screen opens, so a finished rekey never
 * waits for them: until they are known, there is no offer.
 *
 * @returns what a rekey on `rekeyedOn` to the key of `signer` means for the
 *   chat key, or undefined if there is nothing to update or it can't be told.
 *   `signer` is undefined when its address isn't known here.
 */
export function useChatKeyOffer(
  account: { id: string; address: string } | undefined,
  networkId: NetworkId
): (rekeyedOn: NetworkId, signer: string | undefined) => string | undefined {
  const isMessagingEnabled = useIsMessagingEnabled();
  // A signer device reads no network and has no inbox.
  const isSignerMode = useIsSignerMode();
  // The inbox is the active account's.
  const isActive = useWalletStore(
    (state) => !!account && state.wallet?.activeAccountId === account.id
  );
  const canUpdate =
    isMessagingEnabled &&
    !isSignerMode &&
    isActive &&
    networkId === messagingNetworkId();
  const address = canUpdate ? account?.address : undefined;

  const known = useRef<ChatKeyRecords>(undefined);
  useEffect(() => {
    if (!address) return;
    let isCurrent = true;
    readChatKeyRecords(address).then(
      (records) => {
        if (isCurrent) known.current = records;
      },
      () => {}
    );
    return () => {
      isCurrent = false;
      known.current = undefined;
    };
  }, [address]);

  return useCallback((rekeyedOn, signer) => {
    if (!known.current || rekeyedOn !== messagingNetworkId()) return undefined;
    const { kind } = chatKeyStateOf(known.current, signer);
    if (kind === 'v1-only')
      return 'Chat still uses your old key until you update it.';
    if (kind === 'out-of-date')
      return 'Your chat key is out of date until you update it.';
    return undefined;
  }, []);
}
