import algosdk from 'algosdk';
import { NetworkService } from '@/services/network';
import { redactError } from '@/utils/logRedaction';
import type { NetworkId } from '@/types/network';
import { Arc200TransactionService } from './arc200';
import { applyFalconPerByteFee, senderFeeParams } from './pqFees';
import {
  requiresMbr,
  simulateTransfer,
  STORAGE_PAYMENT_AMOUNT,
} from './storagePayment';

// ARC-72 transfer ABI definition
const ARC72_TRANSFER_FROM_ABI = {
  name: 'arc72_transferFrom',
  desc: 'Transfers NFT from one address to another',
  readonly: false,
  args: [
    {
      type: 'address',
      name: 'from',
      desc: 'The current owner of the NFT',
    },
    {
      type: 'address',
      name: 'to',
      desc: 'The destination of the transfer',
    },
    {
      type: 'uint256',
      name: 'tokenId',
      desc: 'The NFT token ID to transfer',
    },
  ],
  returns: { type: 'void', desc: 'No return value' },
};

export interface Arc72TransferParams {
  from: string;
  to: string;
  tokenId: string;
  contractId: number;
  note?: string;
  /** Force funding when rebuilding after a submit race. */
  forceMbrPayment?: boolean;
  networkId?: string;
}

export interface Arc72TransactionGroup {
  transactions: algosdk.Transaction[];
  txnBytes: Uint8Array[];
  needsMbrPayment: boolean;
}

export class Arc72TransactionService {
  /**
   * Build ARC-72 transfer transaction group
   * This creates an atomic transaction group with:
   * 1. Optional payment transaction for MBR (if the contract can't cover the recipient's storage)
   * 2. Application call transaction for arc72_transferFrom
   */
  static async buildArc72TransferGroup(
    params: Arc72TransferParams
  ): Promise<Arc72TransactionGroup> {
    try {
      // Use the networkId from params, or default to NetworkService.getInstance() for backwards compatibility
      const networkService = params.networkId
        ? NetworkService.getInstance(params.networkId as any)
        : NetworkService.getInstance();
      // Both members are signed by `from`: each pays its signer's fee.
      const fee = await senderFeeParams(
        networkService,
        params.from,
        params.networkId as NetworkId | undefined
      );
      const suggestedParams = fee.params;

      if (!algosdk.isValidAddress(params.from)) {
        throw new Error(`Invalid sender address: ${params.from}`);
      }

      if (!algosdk.isValidAddress(params.to)) {
        throw new Error(`Invalid recipient address: ${params.to}`);
      }

      if (!params.tokenId) {
        throw new Error('Token ID is required');
      }

      const transactions: algosdk.Transaction[] = [];

      const { transaction: arc72TransferTxn, simulated } =
        await this.buildArc72TransferCall(
          params,
          suggestedParams,
          networkService
        );
      const needsMbrPayment = await requiresMbr(
        params.from,
        simulated,
        params.forceMbrPayment,
        params.networkId
      );

      // 1. Add MBR payment transaction if needed
      if (needsMbrPayment) {
        // MBR payment goes to the application escrow address, not the recipient
        const appEscrowAddress = algosdk.getApplicationAddress(
          params.contractId
        );

        const mbrPaymentTxn =
          algosdk.makePaymentTxnWithSuggestedParamsFromObject({
            sender: params.from,
            receiver: appEscrowAddress,
            amount: STORAGE_PAYMENT_AMOUNT,
            note: params.note
              ? new Uint8Array(Buffer.from(`MBR for ARC-72: ${params.note}`))
              : new Uint8Array(Buffer.from('MBR for ARC-72 transfer')),
            suggestedParams,
          });
        transactions.push(mbrPaymentTxn);
      }

      // 2. Build ARC-72 transfer application call
      transactions.push(arc72TransferTxn);
      transactions.forEach((txn) => applyFalconPerByteFee(txn, fee));

      // 3. Create atomic transaction group if multiple transactions
      if (transactions.length > 1) {
        const groupId = algosdk.computeGroupID(transactions);
        transactions.forEach((txn) => (txn.group = groupId));
      }

      // 4. Encode transactions
      const txnBytes = transactions.map((txn) =>
        algosdk.encodeUnsignedTransaction(txn)
      );

      return {
        transactions,
        txnBytes,
        needsMbrPayment,
      };
    } catch (error) {
      console.error(
        'Failed to build ARC-72 transfer group:',
        redactError(error)
      );
      throw new Error(
        `ARC-72 transaction build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Build the ARC-72 transfer application call transaction
   */
  private static async buildArc72TransferCall(
    params: Arc72TransferParams,
    suggestedParams: algosdk.SuggestedParams,
    networkService: any
  ): Promise<{ transaction: algosdk.Transaction; simulated: boolean }> {
    try {
      // Validate the recipient address
      if (!algosdk.isValidAddress(params.to)) {
        throw new Error(`Invalid recipient address: ${params.to}`);
      }

      // Create ABI method for proper encoding
      const method = new algosdk.ABIMethod(ARC72_TRANSFER_FROM_ABI);

      // Convert tokenId to proper format for uint256
      const tokenIdBigInt = BigInt(params.tokenId);

      // Encode the method arguments properly
      const addressType = algosdk.ABIType.from('address');
      const uint256Type = algosdk.ABIType.from('uint256');

      // Build app args array with method selector and encoded arguments
      const appArgs = [
        method.getSelector(),
        addressType.encode(params.from),
        addressType.encode(params.to),
        uint256Type.encode(tokenIdBigInt),
      ];

      // Create suggested params without BigInt values for simulation
      const simulationParams = {
        ...suggestedParams,
        fee: Number(suggestedParams.fee),
        minFee: Number(suggestedParams.minFee),
      };

      // First, simulate the transaction to get the required box references
      const simulationTxn = algosdk.makeApplicationNoOpTxnFromObject({
        sender: params.from,
        appIndex: params.contractId,
        appArgs: appArgs,
        note: params.note
          ? new Uint8Array(Buffer.from(params.note))
          : undefined,
        suggestedParams: simulationParams,
      });

      // Create a mock signed transaction with a 64-byte signature
      const mockSignedTxn = new algosdk.SignedTransaction({
        txn: simulationTxn,
        sig: new Uint8Array(64), // 64-byte signature filled with zeros
      });

      const simulateRequest = new algosdk.modelsv2.SimulateRequest({
        txnGroups: [
          new algosdk.modelsv2.SimulateRequestTransactionGroup({
            txns: [mockSignedTxn],
          }),
        ],
        allowEmptySignatures: true,
        allowMoreLogging: true,
        allowUnnamedResources: true,
        fixSigners: true,
      });

      let simulated = false;
      let boxes: { appIndex: number; name: Uint8Array }[] = [];

      try {
        const result = await simulateTransfer(
          simulateRequest,
          simulationTxn,
          simulationParams,
          params.contractId,
          networkService
        );
        // With no answer the call's box references are unknown.
        if (result.failure) throw result.failure;
        const simulateResponse = result.response;
        simulated = result.simulated;

        // Extract box references from simulation
        const unnamedResources =
          simulateResponse.txnGroups?.[0]?.unnamedResourcesAccessed;
        const txnBoxes =
          simulateResponse.txnGroups?.[0]?.txnResults?.at(-1)
            ?.unnamedResourcesAccessed?.boxes;

        if (unnamedResources?.boxes || txnBoxes) {
          const allBoxes = [
            ...(unnamedResources?.boxes || []),
            ...(txnBoxes || []),
          ];

          // Convert simulation box references to transaction format
          // Handle both BigInt and number for app field
          boxes = allBoxes
            .filter((box) => Number(box.app) === params.contractId)
            .map((box) => ({
              appIndex: Number(box.app), // Convert BigInt to number
              name: new Uint8Array(box.name),
            }));
        }
      } catch (error) {
        console.error(
          'Failed to simulate ARC-72 transaction:',
          redactError(error)
        );
        throw error;
      }

      // Build the application call transaction with box references from simulation
      const appCallTxn = algosdk.makeApplicationNoOpTxnFromObject({
        sender: params.from,
        appIndex: params.contractId,
        appArgs: appArgs,
        boxes: boxes,
        note: params.note
          ? new Uint8Array(Buffer.from(params.note))
          : undefined,
        suggestedParams,
      });

      return { transaction: appCallTxn, simulated };
    } catch (error) {
      console.error(
        'Failed to build ARC-72 application call:',
        redactError(error)
      );
      throw new Error(
        `ARC-72 app call build failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }

  /**
   * Estimate the total cost of an ARC-72 transfer
   * This includes the app call fee and potentially MBR payment
   */
  static async estimateArc72TransferCost(params: Arc72TransferParams): Promise<{
    fee: number;
    mbrAmount: number;
    total: number;
    needsMbrPayment: boolean;
  }> {
    try {
      const group = await this.buildArc72TransferGroup(params);
      const needsMbrPayment = group.needsMbrPayment;
      const mbrAmount = needsMbrPayment ? STORAGE_PAYMENT_AMOUNT : 0;
      const total = Arc200TransactionService.groupCost(group);

      return {
        fee: total - mbrAmount,
        mbrAmount,
        total,
        needsMbrPayment,
      };
    } catch (error) {
      console.error(
        'Failed to estimate ARC-72 transfer cost:',
        redactError(error)
      );
      throw new Error(
        `ARC-72 cost estimation failed: ${error instanceof Error ? error.message : 'Unknown error'}`
      );
    }
  }
}
