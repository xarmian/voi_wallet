import { WalletConnectService } from '@/services/walletconnect';
import { WalletConnectV1Client } from '@/services/walletconnect/v1';
import { EXIT_ANSWERS, type CoordinatorTransport } from './requestCoordinator';

export function createCoordinatorTransport(): CoordinatorTransport {
  return {
    rejectRequestV2: (topic, id, error) =>
      WalletConnectService.getInstance().rejectRequest(topic, id as number, {
        code: error.code,
        message: error.message,
      }),
    rejectRequestV1: (id, message, topic) =>
      WalletConnectV1Client.getInstance().rejectRequest(
        id as number,
        message,
        topic
      ),
    rejectProposalV2: (id, _pairingTopic, error) =>
      WalletConnectService.getInstance().rejectProposal(id as number, {
        code: error.code,
        message: error.message,
      }),
    // A rejection by the person keeps the client's own text.
    rejectProposalV1: (id, error) =>
      WalletConnectV1Client.getInstance().rejectSession(
        id,
        error.code === EXIT_ANSWERS.declined.code ? undefined : error.message
      ),
  };
}
