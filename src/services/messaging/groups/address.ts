import algosdk from 'algosdk';
import { MAX_GROUP_MEMBERS, type Member } from './types';

export function groupAddress(
  threshold: number,
  signers: readonly string[]
): string {
  return algosdk
    .multisigAddress({ version: 1, threshold, addrs: [...signers] })
    .toString();
}

interface AddressReads {
  randomBytes: (size: number) => Promise<Uint8Array>;
  hasAuthAddress: (group: string) => Promise<boolean>;
  createSenders: (
    group: string
  ) => Promise<Pick<Member, 'account' | 'signer'>[]>;
}

export async function chooseAddress(
  threshold: number,
  members: readonly Member[],
  reads: AddressReads
) {
  const signers = new Set(members.map((m) => m.signer));
  if (
    members.length < 2 ||
    members.length > MAX_GROUP_MEMBERS ||
    signers.size !== members.length
  )
    throw Error('Invalid group signers');
  // Even 16! fits in six bytes. Sampling permutation numbers without
  // replacement bounds the search even if the random source repeats.
  let remaining = members.reduce((count, _, i) => count * (i + 1), 1);
  const picked = new Map<number, number>();
  const accounts = new Set(members.map((m) => m.account));
  for (let attempt = 0; remaining > 0 && attempt < 10; attempt++) {
    const bytes = await reads.randomBytes(6);
    let index: number;
    try {
      index = bytes.reduce((x, b) => x * 256 + b, 0) % remaining;
    } finally {
      bytes.fill(0);
    }
    let rank = picked.get(index) ?? index;
    remaining--;
    picked.set(index, picked.get(remaining) ?? remaining);
    const pool = members.slice();
    const order: Member[] = [];
    while (pool.length) {
      const slot = rank % pool.length;
      rank = Math.floor(rank / pool.length);
      order.push(pool.splice(slot, 1)[0]);
    }
    const group = groupAddress(
      threshold,
      order.map((m) => m.signer)
    );
    if (await reads.hasAuthAddress(group)) continue;
    if (
      !(await reads.createSenders(group)).some(
        ({ account, signer }) => accounts.has(account) || signers.has(signer)
      )
    )
      return { group, members: order };
  }
  return null;
}
