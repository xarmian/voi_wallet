import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { setCustomNetworks } from '@/services/network/config';
import { NetworkId } from '@/types/network';
import { friendOnNetwork, friendsOnNetwork } from '../friendOnNetwork';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const saved = {
  id: 'alice',
  address: 'A',
  nickname: 'Mom',
  addedAt: 1,
  isFavorite: true,
  profileLastUpdated: 1,
  envoiName: 'alice.voi',
  avatar: 'voi.png',
  bio: 'Bio',
  socialLinks: { site: 'site' },
  nameAddress: 'B',
  dismissedNameAddress: 'C',
  networkNames: {
    'algorand-testnet': { name: 'test.algo', avatar: 'test.png', checkedAt: 1 },
  },
};

it('never shows Envoi or testnet data on Algorand mainnet', () => {
  const friend = friendOnNetwork(saved, ALGO);
  expect(friend.nameService).toBe('NFD');
  expect(friend.nickname).toBe('Mom');
  expect(friend.envoiName).toBeUndefined();
  expect(friend.avatar).toBeUndefined();
  expect(friend.nameAddress).toBeUndefined();
  expect(friend.dismissedNameAddress).toBeUndefined();
  expect(friend.bio).toBeUndefined();
  expect(friend.socialLinks).toBeUndefined();
});
it('shows only the matching network name and avatar', () => {
  expect(friendsOnNetwork([saved], 'algorand-testnet')[0]).toMatchObject({
    envoiName: 'test.algo',
    avatar: 'test.png',
    nickname: 'Mom',
  });
  expect(friendOnNetwork(saved, VOI)).toEqual({
    ...saved,
    nameService: 'Envoi',
  });
  expect(
    friendOnNetwork({ ...saved, envoiName: undefined }, VOI).envoiName
  ).toBeUndefined();
  expect(
    friendOnNetwork(
      { ...saved, networkNames: { [ALGO]: { name: '“fake”', checkedAt: 1 } } },
      ALGO
    ).envoiName
  ).toBeUndefined();
});
it('keeps private labels without a name service', () => {
  const cfg = customConfig();
  setCustomNetworks([cfg]);
  try {
    const friend = friendOnNetwork(
      { ...saved, networkNames: { [cfg.id]: { name: 'fake', checkedAt: 1 } } },
      cfg.id
    );
    expect(friend.nameService).toBeNull();
    expect(friend.nickname).toBe('Mom');
    expect(friend.envoiName).toBeUndefined();
    expect(friend.avatar).toBeUndefined();
    expect(friend.bio).toBeUndefined();
    expect(friend.socialLinks).toBeUndefined();
    expect(friend.nameAddress).toBeUndefined();
    expect(friend.dismissedNameAddress).toBeUndefined();
  } finally {
    setCustomNetworks([]);
  }
});
it.each([ALGO, VOI])(
  'caches a frozen projection per record and network on %s',
  (id) => {
    const first = friendOnNetwork(saved, id);
    expect(Object.isFrozen(first)).toBe(true);
    expect(friendOnNetwork(saved, id)).toBe(first);
    expect(friendOnNetwork({ ...saved }, id)).not.toBe(first);
    expect(friendOnNetwork(saved, id === ALGO ? VOI : ALGO)).not.toBe(first);
  }
);
