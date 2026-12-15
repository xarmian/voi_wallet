import { getNetworkConfig } from '@/services/network/config';
import { messagingNetworkId } from '../messagingNetwork';
import type { AcceptedCreate } from './trust';

export function exportRecord({ list, note }: AcceptedCreate) {
  const { genesisId, genesisHash } = getNetworkConfig(messagingNetworkId());
  const members = list.members.map(({ account, signer }) => ({
    account,
    signer,
  }));
  const record = {
    format: 'voi-group-record',
    version: 1,
    network: genesisId,
    genesisHash,
    address: note.receiver,
    name: list.name,
    multisig: {
      version: 1,
      threshold: list.threshold,
      signers: members.map((m) => m.signer),
    },
    members,
    createdRound: note.round,
    createTxId: note.txId,
  };
  return {
    record,
    fileName: list.name.replace(/[\\/:*?"<>|]/g, '_') + '-group.json',
  };
}
