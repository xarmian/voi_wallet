import { getNetworkConfig } from '@/services/network/config';
import { messagingNetworkId } from '../messagingNetwork';
import { listSigner } from './changeShape';
import type { AcceptedCreate } from './trust';

export function exportRecord({
  list: original,
  note,
  history,
}: AcceptedCreate) {
  const list = history?.current?.list ?? original;
  // The group's address is its first list's multisig; only a change moves it.
  const signer = history?.changes.length ? listSigner(list) : undefined;
  const { genesisId, genesisHash } = getNetworkConfig(messagingNetworkId());
  const members = list.members.map(({ account, signer }) => ({
    account,
    signer,
  }));
  const record = {
    format: 'voi-group-record',
    version: 2,
    ...(signer && signer !== note.receiver ? { authAddress: signer } : {}),
    changes: history?.changes.map(({ round, txId }) => ({ round, txId })) ?? [],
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
