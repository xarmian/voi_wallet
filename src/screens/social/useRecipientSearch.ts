import { messagingNetworkId } from '@/services/messaging/messagingNetwork';
import {
  matchesNickname,
  matchingFriends,
  verifiedEnvoiName,
  safeNetworkName,
} from '@/utils/friendLabel';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { canonicalAddress } from '@/utils/canonicalAddress';
import { getNameProvider } from '@/services/names';
import { useNetworkFriends, useFriendsStore } from '@/store/friendsStore';
import type { Friend } from '@/types/social';

export interface RecipientOption {
  address: string;
  name?: string;
  nickname?: string;
  avatar?: string;
  isFriend: boolean;
}

function friendOption(friend: Friend): RecipientOption {
  return {
    address: friend.address,
    name: verifiedEnvoiName(friend),
    nickname: friend.nickname,
    avatar: friend.avatar,
    isFriend: true,
  };
}

function localResults(
  friends: Friend[],
  query: string,
  address: string | null
): RecipientOption[] {
  if (!query) return friends.map(friendOption);
  if (address) {
    const friend = friends.find((f) => f.address === address);
    return [friend ? friendOption(friend) : { address, isFriend: false }];
  }
  return matchingFriends(friends, query).map(friendOption);
}

async function searchNames(
  query: string,
  friends: Friend[],
  local: RecipientOption[]
) {
  const service = getNameProvider(messagingNetworkId());
  const results = await service?.searchNames(query);
  if (!results?.length) return local;
  const combined = local.slice(0, 3);
  const distinct = results
    .filter((item, i, all) => all.findIndex((r) => r.name === item.name) === i)
    .slice(0, 10);
  for (const { address, name, avatar } of distinct) {
    if (combined.some((r) => r.address === address)) continue;
    const friend = friends.find((f) => f.address === address);
    combined.push(
      friend
        ? friendOption(friend)
        : {
            address,
            name: safeNetworkName(name),
            avatar,
            isFriend: false,
          }
    );
  }
  return combined.slice(0, 10);
}

export function useRecipientSearch() {
  const friends = useNetworkFriends(messagingNetworkId());
  const initialize = useFriendsStore((s) => s.initialize);
  const initialized = useFriendsStore((s) => s.isInitialized);
  // Loaded, or failed to load (then no nickname is known to protect).
  const friendsKnown = useFriendsStore(
    (s) => s.isInitialized || (!s.isLoading && !!s.lastError)
  );
  useEffect(() => {
    if (!initialized) void initialize();
  }, [initialized, initialize]);

  const [input, setInput] = useState<{
    text: string;
    previous: RecipientOption[];
  }>({ text: '', previous: [] });
  const request = useMemo(() => {
    const query = input.text.trim();
    const address = canonicalAddress(query);
    const moved = new Set(
      friends
        .filter((f) => f.nameAddress || f.dismissedNameAddress)
        .map((f) => f.address)
    );
    // A person can type a private nickname into the same field as a network
    // name: no remote search until the friends list is known, and none for
    // text from a nickname.
    return {
      query,
      valid: address !== null,
      remote:
        !address &&
        query.length >= 2 &&
        friendsKnown &&
        !matchesNickname(friends, query),
      local: localResults(friends, query, address),
      // Rows that may stay on screen during a search. A friend whose name moved
      // would look like the answer to a search for that name.
      previous: input.previous.filter((r) => !moved.has(r.address)),
    };
  }, [input, friends, friendsKnown]);
  const [answer, setAnswer] = useState<{
    request: typeof request;
    status: 'loading' | 'failed' | 'done';
    results?: RecipientOption[];
  }>();
  const current = answer?.request === request ? answer : undefined;
  const searchPending =
    request.remote && (!current || current.status === 'loading');
  const searchResults =
    current?.results ??
    (searchPending && !request.local.length ? request.previous : request.local);

  const run = useCallback(async () => {
    setAnswer({ request, status: 'loading' });
    try {
      const results = await searchNames(request.query, friends, request.local);
      setAnswer((old) =>
        old?.request === request ? { request, status: 'done', results } : old
      );
    } catch {
      setAnswer((old) =>
        old?.request === request ? { request, status: 'failed' } : old
      );
    }
  }, [request, friends]);
  useEffect(() => {
    if (!request.remote) return;
    const timer = setTimeout(() => void run(), 400);
    return () => clearTimeout(timer);
  }, [request, run]);
  return {
    friends,
    searchQuery: input.text,
    setSearchQuery: (text: string) =>
      setInput({ text, previous: searchResults }),
    searchResults,
    isLoading: current?.status === 'loading',
    searchFailed: current?.status === 'failed',
    searchPending,
    isValidAddress: request.valid,
    retrySearch: run,
  };
}
