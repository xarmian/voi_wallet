import { useCallback, useEffect, useState } from 'react';
import { getNameProvider, type NameSearchResult } from '@/services/names';
import { NAME_LOOKUP_FAILED_TEXT } from '@/services/names/types';
import { useFriendsStore, useNetworkFriends } from '@/store/friendsStore';
import type { NetworkId } from '@/types/network';
import { isLikelyEnvoiName, resolveAddressOrName } from '@/utils/address';
import { canonicalAddress } from '@/utils/canonicalAddress';
import { matchesNickname, safeNetworkName } from '@/utils/friendLabel';
import { redactError } from '@/utils/logRedaction';

const RESOLVE_DELAY_MS = 500;
const SEARCH_DELAY_MS = 350;
const MAX_RESULTS = 5;
const NICKNAME_NOT_LOOKED_UP =
  "Matches one of your nicknames, so it wasn't looked up. Choose the friend from contacts, or enter their address.";

/** What is known about `query` on `networkId`; valid for that pair only. */
interface Answer {
  query: string;
  networkId: NetworkId;
  /** A lookup is running or waits for the friends list. */
  resolving?: boolean;
  /** Not looked up, because it is part of a nickname; void once it isn't. */
  refused?: boolean;
  address?: string;
  name?: string;
  error?: string;
}

interface Field {
  text: string;
  answer?: Answer;
}

interface Search {
  networkId?: NetworkId;
  busy: boolean;
  results: NameSearchResult[];
}

const NO_SEARCH: Search = { busy: false, results: [] };

export interface RecipientChoice {
  address: string;
  /** Shown with the address. */
  name?: string;
  /** The text to put in the field; the address unless given. */
  input?: string;
}

function answerOf(
  { text, answer }: Field,
  networkId: NetworkId
): Answer | undefined {
  return answer?.query === text.trim() && answer.networkId === networkId
    ? answer
    : undefined;
}

function isFinal(answer: Answer | undefined): boolean {
  return !!answer && !answer.resolving && !answer.refused;
}

function usableResults(results: NameSearchResult[]): NameSearchResult[] {
  const seen = new Set<string>();
  return results
    .filter(({ name, address }) => {
      const key = canonicalAddress(address) ?? address;
      // Without its hidden characters a name could read as someone else's, so
      // it is left out, not cleaned. A name that is an address would hide the
      // address it stands for.
      const isSafe =
        !!name && safeNetworkName(name) === name && !canonicalAddress(name);
      if (!isSafe || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_RESULTS);
}

/**
 * The recipient field: the typed text, the address it stands for on
 * `networkId`, and matching names to choose from. The address, name and error
 * always belong to the current text and network; until those are answered
 * there is none. While not `enabled` the text is kept, and nothing is looked
 * up or exposed.
 */
export function useRecipientResolver(
  networkId: NetworkId,
  { enabled = true }: { enabled?: boolean } = {}
) {
  // Typed text that is part of a private nickname never reaches the name
  // service, so nothing is sent until the friends list is known: loaded, or
  // failed to load (then no nickname is known to protect).
  const friends = useNetworkFriends(networkId);
  const friendsKnown = useFriendsStore(
    (s) => s.isInitialized || (!s.isLoading && !!s.lastError)
  );
  const friendsInitialized = useFriendsStore((s) => s.isInitialized);
  const initializeFriends = useFriendsStore((s) => s.initialize);
  useEffect(() => {
    if (!friendsInitialized) void initializeFriends();
  }, [friendsInitialized, initializeFriends]);

  const [field, setField] = useState<Field>({ text: '' });
  const query = enabled ? field.text.trim() : '';
  const answer = query ? answerOf(field, networkId) : undefined;
  const typedAddress = canonicalAddress(query);
  const address = answer?.address ?? typedAddress ?? '';
  const name = answer?.name ?? null;

  const hasNameService = getNameProvider(networkId) !== null;
  const isNickname = hasNameService && matchesNickname(friends, query);

  const isRefused = isNickname && !!answer?.refused;
  const needsAnswer =
    !!query && !typedAddress && !isRefused && !isFinal(answer);
  useEffect(() => {
    if (!needsAnswer) return;
    let superseded = false;
    const running: Answer = { query, networkId, resolving: true };
    // Replaces only this lookup's own `running` record: after an edit, a
    // choice or a newer lookup there is none, and the result is dropped. So is
    // the result of a lookup whose text has become part of a nickname.
    const finish = (
      result: Pick<Answer, 'address' | 'name' | 'error' | 'refused'>
    ) => {
      if (superseded) return;
      setField((prev) =>
        prev.answer === running
          ? { ...prev, answer: { query, networkId, ...result } }
          : prev
      );
    };
    const resolve = async () => {
      setField((prev) =>
        prev.text.trim() !== query || isFinal(answerOf(prev, networkId))
          ? prev
          : { ...prev, answer: running }
      );
      if (hasNameService && !friendsKnown) return;
      if (isNickname) return finish({ refused: true });
      try {
        const resolved = await resolveAddressOrName(query, networkId);
        const isName = hasNameService && isLikelyEnvoiName(query, networkId);
        if (resolved) {
          finish({
            address: resolved,
            name: isName ? safeNetworkName(query) : undefined,
          });
        } else {
          finish({
            error: isName
              ? (getNameProvider(networkId)?.unresolvedMessage ??
                'Name not found')
              : 'Invalid address',
          });
        }
      } catch (error) {
        console.error('Failed to resolve recipient:', redactError(error));
        finish({ error: NAME_LOOKUP_FAILED_TEXT });
      }
    };
    const timer = setTimeout(() => void resolve(), RESOLVE_DELAY_MS);
    return () => {
      superseded = true;
      clearTimeout(timer);
    };
  }, [needsAnswer, query, networkId, hasNameService, friendsKnown, isNickname]);

  const pattern = query.toLowerCase();
  const searchText =
    hasNameService &&
    friendsKnown &&
    !isNickname &&
    !typedAddress &&
    /^[a-z0-9-_.]{2,}$/.test(pattern) &&
    name?.toLowerCase() !== pattern
      ? pattern
      : null;
  const [search, setSearch] = useState<Search>(NO_SEARCH);
  const shown =
    searchText !== null && search.networkId === networkId ? search : NO_SEARCH;

  // The results stay up while the name is edited, until the next ones arrive,
  // and are dropped when the text is no longer searched.
  const isSearchable = searchText !== null;
  useEffect(() => {
    if (!isSearchable) return;
    return () => setSearch(NO_SEARCH);
  }, [isSearchable]);

  useEffect(() => {
    if (searchText === null) return;
    let superseded = false;
    const run = async () => {
      setSearch((prev) => ({
        networkId,
        busy: true,
        results: prev.networkId === networkId ? prev.results : [],
      }));
      let results: NameSearchResult[] = [];
      try {
        const provider = getNameProvider(networkId);
        results = usableResults(
          (await provider?.searchNames(searchText)) ?? []
        );
      } catch (error) {
        console.error('Failed to search names:', redactError(error));
      }
      if (!superseded) setSearch({ networkId, busy: false, results });
    };
    const timer = setTimeout(() => void run(), SEARCH_DELAY_MS);
    return () => {
      superseded = true;
      clearTimeout(timer);
    };
  }, [searchText, networkId]);

  const setInput = useCallback((text: string) => {
    setField((prev) =>
      text.trim() === prev.text.trim() ? { ...prev, text } : { text }
    );
  }, []);

  /**
   * Sets the text, address and name in one step. It is final for that text:
   * no lookup runs for it. An invalid address shows as an error.
   */
  const choose = useCallback(
    (choice: RecipientChoice) => {
      const chosen = canonicalAddress(choice.address) ?? undefined;
      const text = choice.input ?? chosen ?? choice.address;
      const next: Answer = {
        query: text.trim(),
        networkId,
        address: chosen,
        name: chosen && safeNetworkName(choice.name),
        error: chosen ? undefined : 'Invalid address',
      };
      setField((prev) => {
        const old = answerOf(prev, networkId);
        // The same choice again changes nothing, so an effect may repeat it.
        return prev.text === text &&
          old &&
          isFinal(old) &&
          old.address === next.address &&
          old.name === next.name &&
          old.error === next.error
          ? prev
          : { text, answer: next };
      });
    },
    [networkId]
  );

  return {
    input: field.text,
    setInput,
    choose,
    address,
    name,
    error: isRefused ? NICKNAME_NOT_LOOKED_UP : (answer?.error ?? null),
    isResolving: !!answer?.resolving,
    /** False while the text has neither an address nor an error yet. */
    isSettled: !needsAnswer,
    searchResults: shown.results,
    isSearching: shown.busy,
  };
}
