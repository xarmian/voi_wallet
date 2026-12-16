import type algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { readChatKeyRecordsAt } from '../chatKeyRecords';
import { messagingNetworkId } from '../messagingNetwork';
import { withMessagingDeadline } from '../requestDeadline';
import { checkGroupRound } from './round';

const indexer = () =>
  NetworkService.getInstance(messagingNetworkId()).getIndexerClient();

export async function lookupPayment(txId: string) {
  const { transaction } = await withMessagingDeadline(
    indexer().lookupTransactionByID(txId).do(),
    'group payment'
  );
  if (transaction?.id !== txId) return;
  if (transaction.confirmedRound !== undefined)
    await checkGroupRound(transaction.confirmedRound);
  return transaction;
}

export async function readRekeys(
  address: string,
  through: number | bigint,
  minRound?: number
) {
  const client = indexer();
  const transactions: algosdk.indexerModels.Transaction[] = [];
  const seen = new Set<string>();
  let next: string | undefined;
  for (let page = 0; page < 50; page++) {
    const search = client
      .searchForTransactions()
      .address(address)
      .addressRole('sender')
      .rekeyTo(true)
      .limit(200);
    if (minRound !== undefined) search.minRound(minRound);
    if (next) search.nextToken(next);
    const response = await withMessagingDeadline(search.do(), 'group rekeys');
    if (response.currentRound === undefined || response.currentRound < through)
      throw Error('Incomplete rekey history');
    transactions.push(...response.transactions);
    next = response.nextToken;
    if (!next) return transactions;
    if (seen.has(next)) throw Error('Rekey search stalled');
    seen.add(next);
  }
  throw Error('Too many rekey pages');
}

export function joinReads(readAuth: (address: string) => Promise<string>) {
  return {
    readAuth,
    readRekeys,
    async readRecords(address: string, through: number) {
      const { records, round } = await readChatKeyRecordsAt(address);
      if (round === undefined || round < through)
        throw Error('Incomplete registration history');
      return records;
    },
  };
}
