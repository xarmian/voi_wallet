import type { NetworkConfiguration } from '@/types/network';

/** The wallet-mode tabs, in tab-bar order. */
export type TabName = 'Home' | 'Friends' | 'Discover' | 'NFTs' | 'Settings';

/** The FAB's menu items, in menu order. */
export type FabItemId =
  'discover' | 'swap' | 'send' | 'receive' | 'stake' | 'claim' | 'messages';

export const MESSAGING_SCREENS: ReadonlySet<string> = new Set([
  'MessagesInbox',
  'NewGroup',
  'NewMessage',
  'GroupInvite',
  'GroupChat',
  'GroupPropose',
  'GroupProposalReview',
  'GroupChange',
  'GroupInfo',
  'Chat',
]);

type CapabilitySource = Pick<NetworkConfiguration, 'capabilities'>;

/**
 * Home and Settings always appear. Friends needs messaging or a name service.
 * NFTs needs NFT support. The Discover tab is the FAB's slot in
 * the tab bar, so it stays whatever the network.
 */
export function visibleTabs(cfg: CapabilitySource): TabName[] {
  const { capabilities } = cfg;
  const tabs: TabName[] = ['Home'];
  if (capabilities.messaging || capabilities.envoi || capabilities.names)
    tabs.push('Friends');
  tabs.push('Discover');
  if (capabilities.nfts) tabs.push('NFTs');
  tabs.push('Settings');
  return tabs;
}

/**
 * The FAB items a network offers. Send and Receive always; the rest need the
 * network's capability, and Swap, Stake and Messages also their experimental
 * flag (Stake needs Réti staking and the staking flag).
 */
export function visibleFabItems(
  cfg: CapabilitySource,
  flags: {
    swapEnabled: boolean;
    messagingEnabled: boolean;
    stakingEnabled: boolean;
  }
): FabItemId[] {
  const { capabilities } = cfg;
  const items: FabItemId[] = [];
  if (capabilities.discover) items.push('discover');
  if (capabilities.swap && flags.swapEnabled) items.push('swap');
  items.push('send', 'receive');
  if (capabilities.reti && flags.stakingEnabled) items.push('stake');
  if (capabilities.claims) items.push('claim');
  if (capabilities.messaging && flags.messagingEnabled) items.push('messages');
  return items;
}
