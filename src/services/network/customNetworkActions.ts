/**
 * Adding, editing and deleting a custom network, and the background check of
 * a saved one at launch. Each write runs on the network switch queue, so it
 * can't interleave with a switch; the node check runs before, outside it.
 * Each action captures the wipe epoch first and writes nothing after a wipe.
 */
import { alert } from '@/platform';
import { useNetworkStore, withSwitchTurn } from '@/store/networkStore';
import type { NetworkId } from '@/types/network';
import { errorKind } from '@/utils/logRedaction';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';
import {
  buildCustomNetworkConfig,
  DEFAULT_NETWORK_ID,
  findNetworkConfig,
  getNetworkConfig,
  MAX_CUSTOM_NETWORKS,
  networkByGenesisHashHex,
  validateCustomNetworks,
} from './config';
import {
  ensureCustomNetworkTokens,
  entryFromInput,
  getStoredCustomNetwork,
  getStoredCustomNetworks,
  installCustomNetworks,
  isCustomNetworkStorageLocked,
  parseTokenRecord,
  readTokenRecordRaw,
  restoreTokenRecord,
  validateCustomNetworkInput,
  writeStoredList,
  writeTokenRecord,
  CustomNetworkInputError,
  type CustomNetworkInput,
  type StoredCustomNetwork,
  type TokenRecord,
} from './customNetworks';
import { getCustomNetworkTokens } from './customNetworkTokens';
import {
  assertCustomNodeIdentity,
  checkNodeIdentity,
  NodeCheckError,
} from './nodeIdentity';
import { switchNetworkByPerson } from './switchByPerson';
import { Buffer } from 'buffer';

const activeNetwork = () => useNetworkStore.getState().currentNetwork;

function assertWritable(): void {
  if (isCustomNetworkStorageLocked())
    throw new Error('Saved by a newer version of the app.');
}

function assertValidInput(
  input: CustomNetworkInput,
  mode: 'add' | 'edit',
  editingId?: NetworkId
): void {
  const fields = validateCustomNetworkInput(input, mode, editingId);
  if (Object.keys(fields).length > 0) throw new CustomNetworkInputError(fields);
}

/** Throws with a sentence for the person when `list` can't be installed. */
function assertInstallable(
  list: readonly StoredCustomNetwork[],
  added?: StoredCustomNetwork
): void {
  if (list.length > MAX_CUSTOM_NETWORKS)
    throw new Error(`Up to ${MAX_CUSTOM_NETWORKS} custom networks.`);
  if (added) {
    const hex = Buffer.from(added.genesisHash, 'base64').toString('hex');
    const known = networkByGenesisHashHex(hex);
    if (known)
      throw new Error(
        `This is ${known.name}'s genesis hash. It is already in the list.`
      );
  }
  try {
    validateCustomNetworks(list.map(buildCustomNetworkConfig));
  } catch {
    throw new Error(
      "This network can't be added: it shares its identity with a network already in the list."
    );
  }
}

/**
 * Write `next` with the token record `mutate` makes from a fresh read: the
 * record first (rolled back if the list write fails), then the list, then
 * install both in memory.
 */
async function commit(
  epoch: number,
  build: (record: TokenRecord) => {
    list: StoredCustomNetwork[];
    record: TokenRecord;
  }
): Promise<void> {
  let raw: string | null;
  try {
    raw = await readTokenRecordRaw();
  } catch (error) {
    console.warn('[customNetworks] token record unreadable:', errorKind(error));
    throw new Error("Couldn't read saved node tokens. Try again.");
  }
  if (wipedSince(epoch)) return;
  const { list, record } = build(parseTokenRecord(raw));
  assertInstallable(list);
  const written = await writeTokenRecord(
    record,
    list.map((entry) => entry.id)
  );
  const saved = list.map((entry) => ({
    ...entry,
    algodTokenSet: !!written[entry.id]?.algod,
    indexerTokenSet: !!written[entry.id]?.indexer,
  }));
  try {
    await writeStoredList(saved);
  } catch (error) {
    try {
      await restoreTokenRecord(raw);
    } catch (restoreError) {
      console.warn(
        '[customNetworks] token record rollback failed:',
        errorKind(restoreError)
      );
    }
    throw error;
  }
  installCustomNetworks(saved, written);
}

/** Check the node and save a new custom network; returns its id. */
export async function addCustomNetwork(
  input: CustomNetworkInput
): Promise<NetworkId> {
  const epoch = wipeEpoch();
  assertWritable();
  assertValidInput(input, 'add');
  const entry: StoredCustomNetwork = {
    ...entryFromInput(input, input),
    algodTokenSet: input.algodToken !== '',
    indexerTokenSet: input.indexerToken !== '',
  };
  // Refused before any request: a built-in chain, a duplicate, a sixth.
  assertInstallable([...getStoredCustomNetworks(), entry], entry);

  await checkNodeIdentity({
    algodUrl: entry.algodUrl,
    algodToken: input.algodToken,
    indexerUrl: entry.indexerUrl,
    indexerToken: input.indexerToken,
    genesisHash: entry.genesisHash,
    genesisId: entry.genesisId,
  });

  await withSwitchTurn(async () => {
    if (wipedSince(epoch)) return;
    assertWritable();
    const list = [...getStoredCustomNetworks(), entry];
    assertInstallable(list, entry);
    await commit(epoch, (record) => ({
      list,
      record: {
        ...record,
        [entry.id]: { algod: input.algodToken, indexer: input.indexerToken },
      },
    }));
  });
  return entry.id;
}

/**
 * Save an edit. A changed URL or token (a removed one included) checks the
 * node again first; a label or symbol edit doesn't. The active network is
 * never edited. Blank token fields keep the saved tokens.
 */
export async function editCustomNetwork(
  id: NetworkId,
  input: CustomNetworkInput
): Promise<void> {
  const epoch = wipeEpoch();
  assertWritable();
  const existing = getStoredCustomNetwork(id);
  if (!existing) throw new Error('This network is no longer saved.');
  const name = getNetworkConfig(id).name;
  const refuseActive = () => {
    if (activeNetwork() === id)
      throw new Error(`Switch to another network to edit ${name}.`);
  };
  refuseActive();
  assertValidInput(input, 'edit', id);
  const entry = entryFromInput(input, existing);
  const tokenFor = (
    typed: string,
    remove: boolean | undefined,
    saved: string
  ) => (typed !== '' ? typed : remove ? '' : saved);

  const nodeChanged =
    entry.algodUrl !== existing.algodUrl ||
    entry.indexerUrl !== existing.indexerUrl ||
    input.algodToken !== '' ||
    input.indexerToken !== '' ||
    (!!input.removeAlgodToken && existing.algodTokenSet) ||
    (!!input.removeIndexerToken && existing.indexerTokenSet);
  if (nodeChanged) {
    await ensureCustomNetworkTokens(id);
    const saved = getCustomNetworkTokens(id);
    await checkNodeIdentity({
      algodUrl: entry.algodUrl,
      algodToken: tokenFor(
        input.algodToken,
        input.removeAlgodToken,
        saved.algod
      ),
      indexerUrl: entry.indexerUrl,
      indexerToken: tokenFor(
        input.indexerToken,
        input.removeIndexerToken,
        saved.indexer
      ),
      genesisHash: existing.genesisHash,
      genesisId: existing.genesisId,
    });
  }

  await withSwitchTurn(async () => {
    if (wipedSince(epoch)) return;
    assertWritable();
    refuseActive();
    if (!getStoredCustomNetwork(id))
      throw new Error('This network is no longer saved.');
    await commit(epoch, (record) => {
      const prior = record[id] ?? { algod: '', indexer: '' };
      return {
        list: getStoredCustomNetworks().map((current) =>
          current.id === id ? { ...current, ...entry } : { ...current }
        ),
        record: {
          ...record,
          [id]: {
            algod: tokenFor(
              input.algodToken,
              input.removeAlgodToken,
              prior.algod
            ),
            indexer: tokenFor(
              input.indexerToken,
              input.removeIndexerToken,
              prior.indexer
            ),
          },
        },
      };
    });
  });
}

/**
 * Delete a custom network and its tokens. The active one is switched away
 * from (to the default) first.
 */
export async function deleteCustomNetwork(id: NetworkId): Promise<void> {
  const epoch = wipeEpoch();
  const cfg = findNetworkConfig(id);
  if (!cfg || !getStoredCustomNetwork(id)) return;
  if (activeNetwork() === id) await switchNetworkByPerson(DEFAULT_NETWORK_ID);

  await withSwitchTurn(async () => {
    if (activeNetwork() === id)
      throw new Error(`Switch away from ${cfg.name} before deleting it.`);
    if (wipedSince(epoch)) return;
    const list = getStoredCustomNetworks().filter((entry) => entry.id !== id);
    await writeStoredList(list);
    let tokens: TokenRecord;
    try {
      const raw = await readTokenRecordRaw();
      tokens = await writeTokenRecord(
        parseTokenRecord(raw),
        list.map((entry) => entry.id)
      );
    } catch (error) {
      // The next write prunes the orphan; a wipe deletes the record by name.
      console.warn(
        '[customNetworks] token record not rewritten after delete:',
        errorKind(error)
      );
      tokens = Object.fromEntries(
        list.map((entry) => [entry.id, getCustomNetworkTokens(entry.id)])
      );
    }
    installCustomNetworks(list, tokens);
  });
}

/**
 * The launch check of a saved custom network, run in the background. A node
 * answering as another chain moves the wallet to the default network and says
 * so; anything else (an unreachable node) changes nothing.
 */
export async function verifyCustomNetworkAtLaunch(
  id: NetworkId
): Promise<void> {
  const cfg = findNetworkConfig(id);
  if (!cfg || cfg.kind !== 'custom') return;
  try {
    await assertCustomNodeIdentity(cfg);
  } catch (error) {
    if (!(error instanceof NodeCheckError) || error.reason !== 'mismatch') {
      console.warn(
        '[customNetworks] launch check did not complete:',
        error instanceof NodeCheckError ? error.reason : errorKind(error)
      );
      return;
    }
    if (activeNetwork() !== id) return;
    try {
      await switchNetworkByPerson(DEFAULT_NETWORK_ID);
    } catch (switchError) {
      console.warn(
        '[customNetworks] switch after a failed launch check failed:',
        errorKind(switchError)
      );
      return;
    }
    if (activeNetwork() === id) return;
    alert.show(
      'Network switched',
      `${cfg.name} answered as a different network, so the wallet switched to ${getNetworkConfig(DEFAULT_NETWORK_ID).name}.`
    );
  }
}
