import { NetworkId } from '@/types/network';

export interface SendOption {
  networkId: NetworkId;
  assetId: number;
}

/**
 * The option a send is in. A manual pick that is no longer offered selects
 * nothing: the typed amount is an amount of that asset, never of another one.
 */
export function chooseSendOption({
  options,
  routeNetworkId,
  initialAssetId,
  defaultNetwork,
  userPick,
}: {
  options: SendOption[];
  routeNetworkId?: NetworkId;
  initialAssetId?: number;
  /** The network to prefer when the route names none: where the requested asset lives, else the current network. */
  defaultNetwork: NetworkId;
  userPick?: SendOption | null;
}): SendOption | null {
  if (userPick) {
    return (
      options.find(
        (option) =>
          option.networkId === userPick.networkId &&
          option.assetId === userPick.assetId
      ) ?? null
    );
  }

  const preferred = options.find(
    (option) =>
      option.networkId === (routeNetworkId ?? defaultNetwork) &&
      option.assetId === (initialAssetId ?? 0)
  );
  return preferred ?? (routeNetworkId ? null : (options[0] ?? null));
}
