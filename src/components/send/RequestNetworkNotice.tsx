import React from 'react';
import { Text } from 'react-native';
import { GlassBanner } from '@/components/common/GlassBanner';
import { networkName } from '@/components/network/networkName';
import { useTheme } from '@/contexts/ThemeContext';
import type { NetworkId } from '@/types/network';

interface RequestNetworkNoticeProps {
  requestNetworkId?: NetworkId;
  networkId: NetworkId;
  assetId?: number;
  confirmation?: boolean;
}

export function RequestNetworkNotice({
  requestNetworkId,
  networkId,
  assetId,
  confirmation = false,
}: RequestNetworkNoticeProps) {
  const { theme } = useTheme();
  if (!requestNetworkId || requestNetworkId === networkId) return null;

  const active = networkName(networkId);
  const request = networkName(requestNetworkId);
  const message = confirmation
    ? `This request was made for ${request}. It will be sent on ${active}.`
    : `This request was made for ${request}. You're sending on ${active}: check the asset and amount.`;
  const assetNotice = assetId
    ? ` Asset ID ${assetId} on ${active} may be a different asset, or may not exist.`
    : '';

  return (
    <GlassBanner>
      <Text style={[theme.typography.bodySmall, { color: theme.colors.text }]}>
        {message + assetNotice}
      </Text>
    </GlassBanner>
  );
}
