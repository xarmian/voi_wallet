/**
 * Puts the resources a simulate reports as unnamed into a group's app calls,
 * so the group runs without unnamed resources.
 *
 * The placement follows AlgoKit Utils' populateAppCallResources
 * (https://github.com/algorandfoundation/algokit-utils-ts, MIT License,
 * Copyright (c) 2023 Algorand Foundation):
 *  - a transaction's own resources go on that transaction, which must be an
 *    app call;
 *  - the group's go to the first app call with room, in this order: app-local
 *    and asset-holding pairs (both halves on one transaction), accounts,
 *    boxes (on a transaction that calls the box's app or lists it, else with
 *    the app added), apps, assets, then the extra box references as empty
 *    box references;
 *  - a transaction holds at most 4 accounts and 8 references in all;
 *  - what a transaction already has, or has implicitly (its sender, the app
 *    it calls and that app's address), is not added again, and a resource
 *    any app call in the group already lists is not added for the group.
 * Nothing fits: ResourcePackingError.
 */
import algosdk from 'algosdk';

export const MAX_ACCOUNTS = 4;
export const MAX_REFERENCES = 8;

export class ResourcePackingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResourcePackingError';
  }
}

export interface BoxRef {
  /** The box's app; 0 for the called app (an empty, IO-budget reference). */
  appIndex: bigint;
  name: Uint8Array;
}

export interface AppCallSpec {
  type: 'appl';
  sender: string;
  appId: bigint;
  accounts: string[];
  foreignApps: bigint[];
  foreignAssets: bigint[];
  boxes: BoxRef[];
}

export type TxnSpec = AppCallSpec | { type: 'pay' | 'axfer'; sender: string };

type AddressLike = algosdk.Address | string;

/** Unnamed resources, as simulate reports them for a group or a transaction. */
export interface UnnamedResources {
  accounts?: readonly AddressLike[];
  appLocals?: readonly { account: AddressLike; app: bigint | number }[];
  apps?: readonly (bigint | number)[];
  assetHoldings?: readonly { account: AddressLike; asset: bigint | number }[];
  assets?: readonly (bigint | number)[];
  boxes?: readonly { app: bigint | number; name: Uint8Array }[];
  extraBoxRefs?: number | bigint;
}

export interface SimulatedResources {
  unnamedResourcesAccessed?: UnnamedResources;
  txnResults: readonly { unnamedResourcesAccessed?: UnnamedResources }[];
}

const text = (a: AddressLike) => a.toString();
const id = (n: bigint | number) => BigInt(n);

function refCount(t: AppCallSpec): number {
  return (
    t.accounts.length +
    t.foreignApps.length +
    t.foreignAssets.length +
    t.boxes.length
  );
}

const room = (t: AppCallSpec, refs: number, accounts = 0) =>
  refCount(t) + refs <= MAX_REFERENCES &&
  t.accounts.length + accounts <= MAX_ACCOUNTS;

const hasAccount = (t: AppCallSpec, account: string) =>
  account === t.sender ||
  account === algosdk.getApplicationAddress(t.appId).toString() ||
  t.accounts.includes(account);
const hasApp = (t: AppCallSpec, app: bigint) =>
  app === t.appId || t.foreignApps.includes(app);
const hasAsset = (t: AppCallSpec, asset: bigint) =>
  t.foreignAssets.includes(asset);
const sameBox = (a: BoxRef, b: BoxRef) =>
  a.appIndex === b.appIndex &&
  a.name.length === b.name.length &&
  a.name.every((byte, i) => byte === b.name[i]);

function clone<T extends TxnSpec>(spec: T): T {
  if (spec.type !== 'appl') return { ...spec };
  return {
    ...spec,
    accounts: [...spec.accounts],
    foreignApps: [...spec.foreignApps],
    foreignAssets: [...spec.foreignAssets],
    boxes: spec.boxes.map((b) => ({ ...b })),
  };
}

/** One transaction's own resources, on that transaction. */
function placeOwn(t: AppCallSpec, r: UnnamedResources, index: number): void {
  const full = () =>
    new ResourcePackingError(
      `Transaction ${index + 1} needs more resources than it can hold.`
    );
  if (r.appLocals?.length || r.assetHoldings?.length)
    throw new ResourcePackingError(
      `Transaction ${index + 1} reported shared resources of its own.`
    );
  for (const a of r.accounts ?? []) {
    const account = text(a);
    if (hasAccount(t, account)) continue;
    if (!room(t, 1, 1)) throw full();
    t.accounts.push(account);
  }
  for (const a of r.apps ?? []) {
    const app = id(a);
    if (hasApp(t, app)) continue;
    if (!room(t, 1)) throw full();
    t.foreignApps.push(app);
  }
  for (const a of r.assets ?? []) {
    const asset = id(a);
    if (hasAsset(t, asset)) continue;
    if (!room(t, 1)) throw full();
    t.foreignAssets.push(asset);
  }
  for (const b of r.boxes ?? []) {
    const box = { appIndex: id(b.app), name: b.name };
    if (t.boxes.some((x) => sameBox(x, box))) continue;
    const needsApp = !hasApp(t, box.appIndex);
    if (!room(t, needsApp ? 2 : 1)) throw full();
    if (needsApp) t.foreignApps.push(box.appIndex);
    t.boxes.push(box);
  }
  for (let i = 0n; i < id(r.extraBoxRefs ?? 0); i++) {
    if (!room(t, 1)) throw full();
    t.boxes.push({ appIndex: 0n, name: new Uint8Array() });
  }
}

/**
 * `specs` with simulate's unnamed resources placed; the input is not
 * changed. Throws ResourcePackingError when a resource has nowhere to go.
 */
export function packGroupResources<T extends TxnSpec>(
  specs: readonly T[],
  simulated: SimulatedResources
): T[] {
  const out = specs.map(clone);
  out.forEach((spec, i) => {
    const own = simulated.txnResults[i]?.unnamedResourcesAccessed;
    if (!own) return;
    const empty =
      !own.accounts?.length &&
      !own.apps?.length &&
      !own.assets?.length &&
      !own.boxes?.length &&
      !own.appLocals?.length &&
      !own.assetHoldings?.length &&
      !id(own.extraBoxRefs ?? 0);
    if (empty) return;
    if (spec.type !== 'appl')
      throw new ResourcePackingError(
        `Transaction ${i + 1} needs resources but is not an app call.`
      );
    placeOwn(spec, own, i);
  });

  const group = simulated.unnamedResourcesAccessed;
  if (!group) return out;
  const calls = out.filter((s): s is T & AppCallSpec => s.type === 'appl');
  const first = (fits: (t: AppCallSpec) => boolean, what: string) => {
    const found = calls.find(fits);
    if (!found)
      throw new ResourcePackingError(
        `No app call in the group has room for ${what}.`
      );
    return found;
  };

  // Pairs first: both halves on one transaction.
  for (const pair of group.appLocals ?? []) {
    const account = text(pair.account);
    const app = id(pair.app);
    if (calls.some((t) => hasAccount(t, account) && hasApp(t, app))) continue;
    const t = first(
      (c) =>
        room(
          c,
          (hasAccount(c, account) ? 0 : 1) + (hasApp(c, app) ? 0 : 1),
          hasAccount(c, account) ? 0 : 1
        ),
      'an app-local reference'
    );
    if (!hasAccount(t, account)) t.accounts.push(account);
    if (!hasApp(t, app)) t.foreignApps.push(app);
  }
  for (const pair of group.assetHoldings ?? []) {
    const account = text(pair.account);
    const asset = id(pair.asset);
    if (calls.some((t) => hasAccount(t, account) && hasAsset(t, asset)))
      continue;
    const t = first(
      (c) =>
        room(
          c,
          (hasAccount(c, account) ? 0 : 1) + (hasAsset(c, asset) ? 0 : 1),
          hasAccount(c, account) ? 0 : 1
        ),
      'an asset-holding reference'
    );
    if (!hasAccount(t, account)) t.accounts.push(account);
    if (!hasAsset(t, asset)) t.foreignAssets.push(asset);
  }

  for (const a of group.accounts ?? []) {
    const account = text(a);
    if (calls.some((t) => hasAccount(t, account))) continue;
    first((c) => room(c, 1, 1), 'an account').accounts.push(account);
  }

  for (const b of group.boxes ?? []) {
    const box = { appIndex: id(b.app), name: b.name };
    if (calls.some((t) => t.boxes.some((x) => sameBox(x, box)))) continue;
    const withApp = calls.find((c) => hasApp(c, box.appIndex) && room(c, 1));
    if (withApp) {
      withApp.boxes.push(box);
      continue;
    }
    const t = first((c) => room(c, 2), 'a box reference');
    t.foreignApps.push(box.appIndex);
    t.boxes.push(box);
  }

  for (const a of group.apps ?? []) {
    const app = id(a);
    if (calls.some((t) => hasApp(t, app))) continue;
    first((c) => room(c, 1), 'an app').foreignApps.push(app);
  }

  for (const a of group.assets ?? []) {
    const asset = id(a);
    if (calls.some((t) => hasAsset(t, asset))) continue;
    first((c) => room(c, 1), 'an asset').foreignAssets.push(asset);
  }

  for (let i = 0n; i < id(group.extraBoxRefs ?? 0); i++) {
    first((c) => room(c, 1), 'an extra box reference').boxes.push({
      appIndex: 0n,
      name: new Uint8Array(),
    });
  }
  return out;
}
