import { NetworkService } from '@/services/network';
import {
  findSubmitted,
  type SendAnswer,
} from '@/services/network/submittedTransaction';
import { errorKind } from '@/utils/logRedaction';
import { messagingNetworkId } from './messagingNetwork';
import { withMessagingDeadline } from './requestDeadline';

export type { SendAnswer };

/** Look for a submitted transaction on chain. Never rejects. */
export async function readSend(sent: {
  id: string;
  lastValid?: number | bigint;
}): Promise<SendAnswer> {
  try {
    return await withMessagingDeadline(
      findSubmitted(
        NetworkService.getInstance(messagingNetworkId()).getIndexerClient(),
        sent
      ),
      'sent message (indexer)'
    );
  } catch (error) {
    console.warn("Couldn't look up a sent message:", errorKind(error));
    return { kind: 'unknown' };
  }
}
