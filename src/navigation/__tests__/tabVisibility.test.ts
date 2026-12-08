/**
 * Tabs and FAB items follow the active network's capabilities: a network
 * without messaging has no Friends tab and no Messages item, one without NFTs
 * no NFTs tab, and the FAB offers Discover, Swap and Claim only where the
 * network has them, and Stake only where it has Réti staking. Home, Settings
 * and the Discover slot (the FAB's place in the tab bar) are always there.
 */
import { getNetworkConfig } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import { visibleFabItems, visibleTabs } from '../tabVisibility';

const voi = getNetworkConfig(NetworkId.VOI_MAINNET);
const algorand = getNetworkConfig(NetworkId.ALGORAND_MAINNET);
const flagsOn = { swapEnabled: true, messagingEnabled: true };
const flagsOff = { swapEnabled: false, messagingEnabled: false };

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

  it('hides Friends and NFTs on Algorand, keeping the Discover slot', () => {
    expect(visibleTabs(algorand)).toEqual(['Home', 'Discover', 'Settings']);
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

  it('offers Swap on Algorand only with the swap flag', () => {
    expect(visibleFabItems(algorand, flagsOff)).toEqual([
      'send',
      'receive',
      'stake',
    ]);
  });

  it('offers Stake only with the reti capability, whatever the flags', () => {
    expect(visibleFabItems(voi, flagsOn)).not.toContain('stake');
    expect(
      visibleFabItems(
        { capabilities: { reti: { registryAppId: 1 } } },
        flagsOff
      )
    ).toEqual(['send', 'receive', 'stake']);
    expect(visibleFabItems({ capabilities: {} }, flagsOn)).toEqual([
      'send',
      'receive',
    ]);
  });
});
