/**
 * Settling post-quantum upgrade markers from chain state, at launch.
 *
 * A marker is written on the signer just before an upgrade rekey is
 * submitted. The app can be killed before the outcome is known, and a
 * pending rekey can land later, so each marker is checked against the chain:
 *   - the source's auth address is the signer: the rekey landed; clear it;
 *   - the network is past the marker's last valid round and the auth address
 *     is not the signer: it never landed and now can't; clear it;
 *   - otherwise, or on any failed lookup: keep it.
 * The round is read BEFORE the auth address: read the other way round, a
 * rekey that lands at its last valid round between the two reads would have
 * its marker cleared on a stale auth address.
 */
import { AccountType, PendingUpgrade } from '@/types/wallet';
import { MultiAccountWalletService } from '@/services/wallet';
import { NetworkService } from '@/services/network';
import { redactError } from '@/utils/logRedaction';

/** Whether a marker's rekey has landed or can no longer land. Throws on any failed read. */
async function markerSettled(
  signerAddress: string,
  marker: PendingUpgrade
): Promise<boolean> {
  const lastValid = BigInt(marker.lastValid);
  const network = NetworkService.getInstance(marker.networkId);
  const round = await network.getLastRound();
  const info = await network.getAccountRekeyInfo(
    marker.sourceAddress,
    true,
    true
  );
  if (info.unavailable) throw new Error('Rekey state unavailable');
  if (info.isRekeyed && info.authAddress === signerAddress) return true;
  return round > lastValid;
}

/**
 * Check every marker on every post-quantum record and clear the settled ones.
 * Returns how many it cleared. Never throws: a marker it can't settle stays
 * for the next launch.
 */
export async function reconcilePendingUpgrades(): Promise<number> {
  let cleared = 0;
  try {
    const wallet = await MultiAccountWalletService.readWalletStrict();
    for (const account of wallet?.accounts ?? []) {
      if (account.type !== AccountType.FALCON) continue;
      for (const marker of account.pendingUpgrades ?? []) {
        try {
          if (await markerSettled(account.address, marker)) {
            await MultiAccountWalletService.clearPendingUpgrade(
              account.id,
              marker
            );
            cleared += 1;
          }
        } catch (error) {
          console.warn(
            'Kept a post-quantum upgrade marker it could not settle:',
            redactError(error)
          );
        }
      }
    }
  } catch (error) {
    console.warn(
      'Could not read the wallet to settle post-quantum upgrades:',
      redactError(error)
    );
  }
  return cleared;
}
