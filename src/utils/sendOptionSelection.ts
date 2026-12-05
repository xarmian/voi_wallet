import { NetworkId } from '@/types/network';

export interface SendOption {
  networkId: NetworkId;
  assetId: number;
}

export function chooseSendOption({
  options,
  routeNetworkId,
  initialAssetId,
  currentNetwork,
  userPick,
}: {
  options: SendOption[];
  routeNetworkId?: NetworkId;
  initialAssetId?: number;
  currentNetwork: NetworkId;
  userPick?: SendOption | null;
}): SendOption | null {
  const manualOption =
    userPick &&
    options.find(
      (option) =>
        option.networkId === userPick.networkId &&
        option.assetId === userPick.assetId
    );
  if (manualOption) return manualOption;

  const preferred = options.find(
    (option) =>
      option.networkId === (routeNetworkId ?? currentNetwork) &&
      option.assetId === (initialAssetId ?? 0)
  );
  return preferred ?? (routeNetworkId ? null : (options[0] ?? null));
}
