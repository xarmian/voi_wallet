import React, { useCallback, useState } from 'react';
import { Pressable } from 'react-native';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import NetworkBadge from './NetworkBadge';
import NetworkSwitcherSheet from './NetworkSwitcherSheet';

/** The active network in Home's header: tap it to switch networks. */
export default function NetworkPill() {
  const config = useCurrentNetworkConfig();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Switch network, current ${config.name}`}
      >
        <NetworkBadge size="small" />
      </Pressable>
      <NetworkSwitcherSheet visible={open} onClose={close} />
    </>
  );
}
