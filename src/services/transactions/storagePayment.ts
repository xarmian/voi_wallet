/**
 * The storage payment of a contract token transfer (ARC-200 or ARC-72). A new
 * holder needs a box, and the contract's own account must hold the minimum
 * balance for it. The node, asked by simulating the transfer alone, says
 * whether the sender has to pay for that box.
 */
import { withTimeout } from '@/utils/withTimeout';
import algosdk from 'algosdk';
import type { NetworkService } from '@/services/network';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { MultiAccountWalletService } from '@/services/wallet';
import { checkRemoteSigningRequired } from '@/services/remoteSigner/signingRouter';
import { NetworkId } from '@/types/network';

/** The minimum balance one holder's box adds to the contract (28500 microVOI). */
export const STORAGE_PAYMENT_AMOUNT = 28500;

export async function requiresMbr(
  sender: string,
  simulated: boolean,
  force: boolean | undefined,
  networkId: string | undefined,
  groupSender = false
) {
  if (force || !simulated) return true;
  if (groupSender) return false;
  try {
    const accounts = await MultiAccountWalletService.getAllAccounts();
    const info = await SecureKeyManager.getSigningInfo(
      sender,
      networkId as NetworkId
    );
    const account = accounts.find((a) => a.address === sender);
    const signer = accounts.find((a) => a.address === info.signingAddress);
    if (!account || !signer) return true;
    return (
      checkRemoteSigningRequired(account).needsRemoteSigning ||
      checkRemoteSigningRequired(signer).needsRemoteSigning
    );
  } catch {
    return true;
  }
}

/**
 * Simulates the transfer alone, then, if that fails, behind the storage
 * payment. `failure` is set only when neither request got an answer.
 */
export async function simulateTransfer(
  request: algosdk.modelsv2.SimulateRequest,
  transaction: algosdk.Transaction,
  suggestedParams: algosdk.SuggestedParams,
  contractId: number,
  networkService: NetworkService
) {
  const simulate = async (txns: algosdk.Transaction[]) => {
    request.txnGroups[0].txns = txns.map(
      (txn) => new algosdk.SignedTransaction({ txn, sig: new Uint8Array(64) })
    );
    return withTimeout(
      networkService.getAlgodClient().simulateTransactions(request).do(),
      10000,
      new Error('Simulation timed out')
    );
  };
  let group;
  let simulated = false;
  const failures: unknown[] = [];
  try {
    const response = await simulate([transaction]);
    group = response.txnGroups?.[0];
    // Success can also mean the contract's escrow surplus covered a new box.
    // That is acceptable because the contract accepts the transfer as-is.
    simulated =
      !!group &&
      !group.failureMessage &&
      group.txnResults?.length === 1 &&
      group.txnResults.every(
        (result) => !!result.txnResult && !result.txnResult.poolError
      );
  } catch (error) {
    // Any simulation error keeps the MBR payment (fail-safe overpay).
    failures.push(error);
  }
  if (!simulated) {
    const payment = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: transaction.sender,
      receiver: algosdk.getApplicationAddress(contractId),
      amount: STORAGE_PAYMENT_AMOUNT,
      suggestedParams,
    });
    const funded = [payment, transaction];
    algosdk.assignGroupID(funded);
    try {
      // Discover resources with funding, without changing the MBR decision.
      group = (await simulate(funded)).txnGroups?.[0];
    } catch (error) {
      // Keep any resources discovered by the first attempt.
      failures.push(error);
    }
  }
  return {
    response: { txnGroups: group ? [group] : [] },
    simulated,
    failure: failures.length === 2 ? failures[1] : undefined,
  };
}
