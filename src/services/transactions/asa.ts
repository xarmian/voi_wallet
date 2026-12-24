import algosdk from 'algosdk';
import { NetworkService } from '../network';
import { SecureKeyManager } from '../secure/keyManager';
import { NetworkId } from '@/types/network';
import {
  assertActiveNetwork,
  getActiveNetworkId,
} from '@/services/network/activeNetwork';
import { getNetworkConfig } from '@/services/network/config';
import { boundedNodeRead } from '@/services/network/nodeRead';
import { applyFalconPerByteFee, senderFeeParams } from './pqFees';

export interface AsaOptInParams {
  assetId: number;
  from: string;
  networkId?: NetworkId;
  suggestedParams?: algosdk.SuggestedParams;
}

export interface AsaOptOutParams {
  assetId: number;
  from: string;
  networkId?: NetworkId;
  creator?: string;
  suggestedParams?: algosdk.SuggestedParams;
}

/**
 * Build an ASA opt-in transaction
 * Opt-in is achieved by sending a zero amount asset transfer to yourself
 */
export async function buildAsaOptInTransaction(
  params: AsaOptInParams
): Promise<algosdk.Transaction> {
  const { assetId, from, networkId } = params;

  const networkService = networkId
    ? NetworkService.getInstance(networkId)
    : NetworkService.getInstance(getActiveNetworkId());

  // A caller's own params are used as given; fetched params follow the
  // sender's signer (a post-quantum signer pays the Falcon fee).
  const fee = params.suggestedParams
    ? undefined
    : await senderFeeParams(
        networkService,
        from,
        networkId ?? getActiveNetworkId()
      );
  const suggestedParams = params.suggestedParams ?? fee!.params;

  const optInTxn = algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: from,
    receiver: from, // Send to self
    amount: 0, // Zero amount for opt-in
    assetIndex: assetId,
    suggestedParams,
  });
  if (fee) applyFalconPerByteFee(optInTxn, fee);

  return optInTxn;
}

/**
 * Build an ASA opt-out transaction
 * Opt-out requires closing out the asset by sending entire balance back to creator
 */
export async function buildAsaOptOutTransaction(
  params: AsaOptOutParams
): Promise<algosdk.Transaction> {
  const { assetId, from, creator, networkId } = params;

  const networkService = networkId
    ? NetworkService.getInstance(networkId)
    : NetworkService.getInstance(getActiveNetworkId());

  // As for the opt-in: a caller's own params as given, fetched ones by signer.
  const fee = params.suggestedParams
    ? undefined
    : await senderFeeParams(
        networkService,
        from,
        networkId ?? getActiveNetworkId()
      );
  const suggestedParams = params.suggestedParams ?? fee!.params;

  // Get asset info if creator not provided
  let assetCreator = creator;
  if (!assetCreator) {
    const assetInfo = await boundedNodeRead(
      networkService.getAlgodClient().getAssetByID(assetId).do()
    );
    // algosdk >=3.8 types Asset.params as optional. Without params there is
    // no creator to close out to, and algosdk would reject the undefined
    // receiver anyway, so fail here with the not-found error.
    if (!assetInfo?.params) {
      throw new Error(`Asset ${assetId} not found`);
    }
    assetCreator = assetInfo.params.creator;
  }

  // Get account info to determine balance
  const accountInfo = await boundedNodeRead(
    networkService.getAlgodClient().accountInformation(from).do()
  );
  const assetHolding = accountInfo.assets?.find((asset) => {
    const holdingId = Number(asset.assetId);
    return holdingId === assetId;
  });

  if (!assetHolding) {
    throw new Error(`Account is not opted into asset ${assetId}`);
  }

  const balance = assetHolding.amount;

  const optOutTxn = algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: from,
    receiver: assetCreator, // Send remaining balance to creator
    amount: balance,
    assetIndex: assetId,
    closeRemainderTo: assetCreator, // Close out the asset
    suggestedParams,
  });
  if (fee) applyFalconPerByteFee(optOutTxn, fee);

  return optOutTxn;
}

const AIRGAP_ASSET_COPY =
  "Adding or removing assets isn't available for air-gapped accounts yet.";

/**
 * Whether an airgap signer signs for `address`. Opt-in and opt-out sign
 * directly and offer no QR code, so such an account is refused up front.
 */
async function isSignedByAirgap(
  address: string,
  networkId: NetworkId
): Promise<boolean> {
  const route = await SecureKeyManager.resolveSigningRoute(address, networkId);
  return route.kind === 'remote-signer';
}

/**
 * Validate if account can opt-in to an asset
 * Checks for sufficient balance to cover MBR increase
 */
export async function validateAsaOptIn(
  address: string,
  assetId: number,
  networkId?: NetworkId
): Promise<{ valid: boolean; error?: string; mbrCost?: number }> {
  try {
    const id = networkId ?? getActiveNetworkId();
    const networkService = NetworkService.getInstance(id);

    // Check if already opted in
    const accountInfo = await boundedNodeRead(
      networkService.getAlgodClient().accountInformation(address).do()
    );

    if (!accountInfo) {
      return {
        valid: false,
        error: 'Could not fetch account information',
      };
    }

    const alreadyOptedIn = accountInfo.assets?.some((asset) => {
      const holdingId = Number(asset.assetId);
      return holdingId === assetId;
    });

    if (alreadyOptedIn) {
      return {
        valid: false,
        error: 'Already opted into this asset',
      };
    }

    if (await isSignedByAirgap(address, id)) {
      return { valid: false, error: AIRGAP_ASSET_COPY };
    }

    // Calculate MBR cost for opt-in (0.1 ALGO/VOI per asset)
    const MBR_PER_ASSET = 100000; // microAlgos/microVoi

    const normalizeBalanceValue = (value: unknown): number | null => {
      if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
      }

      if (typeof value === 'bigint') {
        const asNumber = Number(value);
        return Number.isFinite(asNumber) ? asNumber : null;
      }

      if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      }

      return null;
    };

    const currentBalance = normalizeBalanceValue(accountInfo.amount);
    const minBalance = normalizeBalanceValue(accountInfo.minBalance);

    if (currentBalance === null || minBalance === null) {
      return {
        valid: false,
        error: 'Invalid account balance information',
      };
    }

    const availableBalance = currentBalance - minBalance;

    if (availableBalance < MBR_PER_ASSET) {
      return {
        valid: false,
        error: `Insufficient balance for opt-in. Need ${MBR_PER_ASSET / 1000000} ${getNetworkConfig(id).nativeToken} for minimum balance requirement`,
        mbrCost: MBR_PER_ASSET,
      };
    }

    return {
      valid: true,
      mbrCost: MBR_PER_ASSET,
    };
  } catch (error) {
    return {
      valid: false,
      error: `Failed to validate opt-in: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Validate if account can opt-out of an asset
 * Ensures balance is zero or handles close-out
 */
export async function validateAsaOptOut(
  address: string,
  assetId: number,
  networkId?: NetworkId
): Promise<{ valid: boolean; error?: string; warning?: string }> {
  try {
    const id = networkId ?? getActiveNetworkId();
    const networkService = NetworkService.getInstance(id);

    const accountInfo = await boundedNodeRead(
      networkService.getAlgodClient().accountInformation(address).do()
    );
    const assetHolding = accountInfo.assets?.find((asset) => {
      const holdingId = Number(asset.assetId);
      return holdingId === assetId;
    });

    if (!assetHolding) {
      return {
        valid: false,
        error: 'Not opted into this asset',
      };
    }

    if (await isSignedByAirgap(address, id)) {
      return { valid: false, error: AIRGAP_ASSET_COPY };
    }

    const balance = assetHolding.amount || 0;

    if (balance > 0) {
      return {
        valid: true,
        warning: `You have a balance of ${balance} units. This will be sent back to the asset creator.`,
      };
    }

    return { valid: true };
  } catch (error) {
    return {
      valid: false,
      error: `Failed to validate opt-out: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Sign and submit an ASA opt-in transaction
 */
export async function submitAsaOptIn(
  assetId: number,
  address: string,
  networkId: NetworkId,
  pin?: string
): Promise<string> {
  // Only the active network: nothing is validated, built or signed for
  // another one.
  assertActiveNetwork(networkId);

  // Validate opt-in
  const validation = await validateAsaOptIn(address, assetId, networkId);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const networkService = NetworkService.getInstance(networkId);

  // Build transaction
  const txn = await buildAsaOptInTransaction({
    assetId,
    from: address,
    networkId,
  });

  // Sign transaction. TASK-425: resolve the signing route on the network the
  // txn was built for and is submitted to, not the app's active network. A
  // post-quantum signer may sign this (the fee above is built for it).
  const signedTxn = await SecureKeyManager.signTransaction(
    txn,
    address,
    pin,
    networkId,
    undefined,
    { allowPostQuantum: true }
  );

  // The network may have changed while signing: submit nothing then.
  assertActiveNetwork(networkId);

  // Submit transaction
  const { txId } = await networkService.submitTransaction(signedTxn);

  return txId;
}

/**
 * Sign and submit an ASA opt-out transaction
 */
export async function submitAsaOptOut(
  assetId: number,
  address: string,
  networkId: NetworkId,
  pin?: string
): Promise<string> {
  // Only the active network: nothing is validated, built or signed for
  // another one.
  assertActiveNetwork(networkId);

  // Validate opt-out
  const validation = await validateAsaOptOut(address, assetId, networkId);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const networkService = NetworkService.getInstance(networkId);

  // Build transaction
  const txn = await buildAsaOptOutTransaction({
    assetId,
    from: address,
    networkId,
  });

  // Sign transaction. TASK-425: resolve the signing route on the network the
  // txn was built for and is submitted to, not the app's active network. A
  // post-quantum signer may sign this (the fee above is built for it).
  const signedTxn = await SecureKeyManager.signTransaction(
    txn,
    address,
    pin,
    networkId,
    undefined,
    { allowPostQuantum: true }
  );

  // The network may have changed while signing: submit nothing then.
  assertActiveNetwork(networkId);

  // Submit transaction
  const { txId } = await networkService.submitTransaction(signedTxn);

  return txId;
}
