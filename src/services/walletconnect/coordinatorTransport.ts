import { WalletConnectService } from '@/services/walletconnect';
import { WalletConnectV1Connections } from '@/services/walletconnect/v1';
import { EXIT_ANSWERS, type CoordinatorTransport } from './requestCoordinator';

export function createCoordinatorTransport(): CoordinatorTransport {
  return {
    rejectRequestV2: (topic, id, error) =>
      WalletConnectService.getInstance().rejectRequest(topic, id as number, {
        code: error.code,
        message: error.message,
      }),
    rejectRequestV1: (id, message, topic) =>
      WalletConnectV1Connections.getInstance().rejectRequest(
        topic,
        id as number,
        message
      ),
    rejectProposalV2: (id, _pairingTopic, error) =>
      WalletConnectService.getInstance().rejectProposal(id as number, {
        code: error.code,
        message: error.message,
      }),
    // A rejection by the person keeps the client's own text.
    rejectProposalV1: (id, topic, error) =>
      WalletConnectV1Connections.getInstance().rejectSession(
        topic,
        id,
        error.code === EXIT_ANSWERS.declined.code ? undefined : error.message
      ),
    holdV1: (topic) =>
      WalletConnectV1Connections.getInstance().holdSocket(topic),
  };
}
