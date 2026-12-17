import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { useEnlargedText } from '@/hooks/useEnlargedText';
import { useCurrentNetworkConfig } from '@/store/networkStore';
import { GlassSurface } from '@/components/common/GlassSurface';
import { useTheme } from '@/contexts/ThemeContext';
import NetworkBadge from './NetworkBadge';
import NetworkSwitcherSheet from './NetworkSwitcherSheet';

/** The active network in Home's header: tap it to switch networks. */
export default function NetworkPill() {
  const { theme } = useTheme();
  const config = useCurrentNetworkConfig();
  const enlarged = useEnlargedText();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Switch network, current ${config.name}`}
        // A pill wider than the header's line shrinks to it.
        style={enlarged && styles.enlarged}
      >
        <GlassSurface
          level={1}
          style={[
            styles.pill,
            {
              borderRadius: theme.borderRadius.pill,
              paddingHorizontal: theme.spacing.sm,
            },
          ]}
        >
          <NetworkBadge compact />
        </GlassSurface>
      </Pressable>
      <NetworkSwitcherSheet visible={open} onClose={close} />
    </>
  );
}

const styles = StyleSheet.create({
  pill: { minHeight: 44, minWidth: 44, justifyContent: 'center' },
  enlarged: { flexShrink: 1 },
});
