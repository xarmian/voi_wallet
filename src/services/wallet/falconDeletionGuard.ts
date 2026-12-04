/**
 * Deleting a post-quantum record while it may control an account would strand
 * that account: nothing on this device could sign for it any more. So the
 * delete is refused when:
 *   - the record carries a pending upgrade marker (a rekey to it may land);
 *   - any wallet account's fresh auth address on Voi or Algorand is it;
 *   - the indexer finds any account (in this wallet or not) rekeyed to it on
 *     either network;
 *   - any of those lookups fails: it fails closed, saying so.
 * Every delete path for a post-quantum record calls this: the Settings delete
 * before its confirmation, and last the store's delete, which hands it to the
 * service delete to run under the key's lock. Delete Everything is exempt, as
 * it is from every per-account check.
 */
import { AccountMetadata, AccountType } from '@/types/wallet';
import { MultiAccountWalletService } from '@/services/wallet';
import { NetworkService } from '@/services/network';
import { getNetworkDisplayName } from '@/services/network/config';
import AuthAccountDiscovery from '@/services/auth-account-discovery';
import { CHAIN_NETWORKS, type ChainNetwork } from './accountState';

export interface FalconDeletionRefusal {
  title: string;
  message: string;
  /** The accounts the key controls (or is being upgraded for), as named. */
  controlled: string[];
}

export const FALCON_DELETION_REFUSED_TITLE = "Can't delete this key";
export const FALCON_DELETION_UNCHECKED_COPY =
  "Couldn't check the network to see whether this post-quantum key still signs for another account, so it wasn't deleted. Try again when you're online.";

const short = (address: string) =>
  `${address.slice(0, 6)}...${address.slice(-4)}`;

class Unchecked extends Error {}

/** Named once each, in the order found, with the networks it was found on. */
class Controlled {
  private readonly order: string[] = [];
  private readonly networks = new Map<string, Set<ChainNetwork>>();
  private readonly names = new Map<string, string>();

  add(address: string, name: string, network?: ChainNetwork): void {
    if (!this.names.has(address)) {
      this.order.push(address);
      this.names.set(address, name);
      this.networks.set(address, new Set());
    }
    if (network) this.networks.get(address)!.add(network);
  }

  get size(): number {
    return this.order.length;
  }

  list(): string[] {
    return this.order.map((a) => this.names.get(a)!);
  }

  describe(): string {
    return this.order
      .map((a) => {
        const on = [...this.networks.get(a)!].map(getNetworkDisplayName);
        return on.length > 0
          ? `${this.names.get(a)} on ${on.join(' and ')}`
          : this.names.get(a)!;
      })
      .join(', ');
  }
}

/**
 * Null when the record may be deleted; otherwise why not. Only a FALCON
 * record is checked. The record and the wallet are re-read from storage.
 */
export async function falconDeletionRefusal(
  account: Pick<AccountMetadata, 'id' | 'address' | 'type'>
): Promise<FalconDeletionRefusal | null> {
  if (account.type !== AccountType.FALCON) return null;
  try {
    const wallet = await MultiAccountWalletService.readWalletStrict();
    const accounts = wallet?.accounts ?? [];
    const record = accounts.find((a) => a.id === account.id);
    // Gone, or no longer this key: the delete's own precondition refuses it.
    if (
      !record ||
      record.type !== AccountType.FALCON ||
      record.address !== account.address
    ) {
      return null;
    }
    const F = record.address;
    const nameOf = (address: string) => {
      const known = accounts.find((a) => a.address === address);
      return known?.label?.trim()
        ? `${known.label.trim()} (${short(address)})`
        : short(address);
    };

    const pending = record.pendingUpgrades ?? [];
    if (pending.length > 0) {
      const upgrading = new Controlled();
      for (const marker of pending) {
        upgrading.add(
          marker.sourceAddress,
          nameOf(marker.sourceAddress),
          marker.networkId as ChainNetwork
        );
      }
      return {
        title: FALCON_DELETION_REFUSED_TITLE,
        message: `An upgrade to this post-quantum key is still pending for ${upgrading.describe()}. Try again after it settles.`,
        controlled: upgrading.list(),
      };
    }

    const controlled = new Controlled();
    const others = accounts.filter((a) => a.id !== record.id);
    await Promise.all(
      CHAIN_NETWORKS.flatMap((network) =>
        others.map(async (other) => {
          const info = await NetworkService.getInstance(
            network
          ).getAccountRekeyInfo(other.address, true, true);
          if (info.unavailable) throw new Unchecked();
          if (info.isRekeyed && info.authAddress === F) {
            controlled.add(other.address, nameOf(other.address), network);
          }
        })
      )
    );

    const found = await AuthAccountDiscovery.discoverAuthAccounts({
      ledgerAddresses: [F],
      networks: [...CHAIN_NETWORKS],
      includeExisting: true,
      strict: true,
    });
    if (found.errors && found.errors.length > 0) throw new Unchecked();
    for (const hit of found.authAccounts) {
      controlled.add(
        hit.address,
        nameOf(hit.address),
        hit.networkId as ChainNetwork
      );
    }

    if (controlled.size === 0) return null;
    const one = controlled.size === 1;
    return {
      title: FALCON_DELETION_REFUSED_TITLE,
      message: `This post-quantum key signs for ${controlled.describe()}. Deleting it would leave ${one ? 'that account' : 'those accounts'} with no key on this device. Remove the rekey first, or keep this key.`,
      controlled: controlled.list(),
    };
  } catch {
    return {
      title: FALCON_DELETION_REFUSED_TITLE,
      message: FALCON_DELETION_UNCHECKED_COPY,
      controlled: [],
    };
  }
}
