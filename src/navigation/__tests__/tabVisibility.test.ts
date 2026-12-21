/**
 * Tabs and FAB items follow the active network's capabilities: a network
 * without messaging has no Messages item, one without NFTs
 * no NFTs tab, and the FAB offers Discover, Swap and Claim only where the
 * network has them, and Stake only where it has Réti staking and the staking
 * setting is on. Home, Settings
 * and the Discover slot (the FAB's place in the tab bar) are always there.
 */
import { getNetworkConfig } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import { customConfig } from '@/__tests__/fixtures/customNetwork';
import {
  MESSAGING_SCREENS,
  visibleFabItems,
  visibleTabs,
} from '../tabVisibility';

const voi = getNetworkConfig(NetworkId.VOI_MAINNET);
const algorand = getNetworkConfig(NetworkId.ALGORAND_MAINNET);
const flagsOn = {
  swapEnabled: true,
  messagingEnabled: true,
  stakingEnabled: true,
};
const flagsOff = {
  swapEnabled: false,
  messagingEnabled: false,
  stakingEnabled: false,
};

describe('visibleTabs', () => {
  it('shows every tab on Voi', () => {
    expect(visibleTabs(voi)).toEqual([
      'Home',
      'Friends',
      'Discover',
      'NFTs',
      'Settings',
    ]);
  });

  it('hides Friends on a custom network without names or messaging', () => {
    expect(visibleTabs(customConfig())).not.toContain('Friends');
  });

  it('identifies all messaging routes', () => {
    expect([...MESSAGING_SCREENS].sort()).toEqual(
      [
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
      ].sort()
    );
  });

  it('shows Friends and NFTs on Algorand', () => {
    expect(visibleTabs(algorand)).toEqual([
      'Home',
      'Friends',
      'Discover',
      'NFTs',
      'Settings',
    ]);
  });
});

describe('visibleFabItems', () => {
  it('offers every item on Voi with the flags on', () => {
    expect(visibleFabItems(voi, flagsOn)).toEqual([
      'discover',
      'swap',
      'send',
      'receive',
      'claim',
      'messages',
    ]);
  });

  it('keeps the experimental flags on Voi', () => {
    expect(visibleFabItems(voi, flagsOff)).toEqual([
      'discover',
      'send',
      'receive',
      'claim',
    ]);
  });

  it('offers no Discover, Claim or Messages on Algorand', () => {
    expect(visibleFabItems(algorand, flagsOn)).toEqual([
      'swap',
      'send',
      'receive',
      'stake',
    ]);
  });

  it('offers Swap and Stake on Algorand only with their flags', () => {
    expect(visibleFabItems(algorand, flagsOff)).toEqual(['send', 'receive']);
    expect(
      visibleFabItems(algorand, { ...flagsOff, stakingEnabled: true })
    ).toEqual(['send', 'receive', 'stake']);
  });

  it('offers Stake only with the reti capability and the staking flag', () => {
    const reti = { capabilities: { reti: { registryAppId: 1 } } };
    expect(visibleFabItems(voi, flagsOn)).not.toContain('stake');
    expect(
      visibleFabItems(reti, { ...flagsOff, stakingEnabled: true })
    ).toEqual(['send', 'receive', 'stake']);
    expect(
      visibleFabItems(reti, { ...flagsOn, stakingEnabled: false })
    ).toEqual(['send', 'receive']);
    expect(visibleFabItems({ capabilities: {} }, flagsOn)).toEqual([
      'send',
      'receive',
    ]);
  });
});
