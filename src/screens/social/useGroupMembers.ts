import { useEffect, useRef, useState } from 'react';
import {
  checkCreator,
  GroupMemberError,
  readMember,
} from '@/services/messaging/groups/create';
import { MAX_GROUP_MEMBERS } from '@/services/messaging/groups/types';
import type { RecipientOption } from './useRecipientSearch';
import { useMemberNames } from './useMemberNames';

export const limitCopy = 'A group can have up to 16 people, including you.';

interface Choice {
  address: string;
  name?: string;
  signer?: string;
  chatKey?: Uint8Array;
  error?: GroupMemberError;
}

function problem(
  error: GroupMemberError,
  creator: string,
  name: (address: string) => string
) {
  const { account, reason, other } = error;
  if (account === creator) {
    if (reason === 'falcon')
      return "This account uses a post-quantum key, which can't sign in groups yet. Switch to a standard account to create a group.";
    if (reason === 'failed')
      return "Couldn't check your chat key. Check your connection and try again.";
    if (reason === 'unsupported-route')
      return "This account can't create a group.";
    return 'Update your chat key before you create a group.';
  }
  const who = name(account);
  switch (reason) {
    case 'none':
      return `${who} hasn't enabled encrypted messaging yet.`;
    case 'v1-only':
      return `${who} needs to update their chat key first.`;
    case 'out-of-date':
      return `${who} changed keys and hasn't updated chat yet.`;
    case 'falcon':
      return `${who}'s account uses a post-quantum key, which can't sign in groups yet.`;
    case 'unchecked':
      return `${who}'s chat key can't be checked on this device.`;
    case 'duplicate-signer':
      return `${who} and ${name(other!)} are signed for by the same key, so only one of them can be in the group.`;
    case 'limit':
      return limitCopy;
    default:
      return `Couldn't check ${who}. Try again.`;
  }
}

export function useGroupMembers(
  address: string,
  ready: boolean,
  additionsOnly = false
) {
  const [choices, setChoices] = useState<Choice[]>(
    additionsOnly ? [] : [{ address }]
  );
  const running = useRef(new Set<Choice>());
  useEffect(() => {
    if (!ready) return;
    for (const choice of choices) {
      if (running.current.size >= 4) break;
      if (choice.signer || choice.error || running.current.has(choice))
        continue;
      running.current.add(choice);
      function complete(result: Partial<Choice>) {
        running.current.delete(choice);
        // Each retry or reselection has its own identity, even at the same address.
        setChoices((old) =>
          old.map((item) => (item === choice ? { ...item, ...result } : item))
        );
      }
      const check = choice.address === address ? checkCreator : readMember;
      void check(choice.address).then(
        ({ signer, chatKey }) => complete({ signer, chatKey }),
        (error) =>
          complete({
            error:
              error instanceof GroupMemberError
                ? error
                : new GroupMemberError(choice.address, 'failed'),
          })
      );
    }
  }, [choices, address, ready]);
  const accounts = choices.map((c) => c.address);
  const resolve = useMemberNames(accounts);
  const name = (a: string) =>
    resolve(a, { found: choices.find((c) => c.address === a)?.name });
  const signers = new Map<string, string>();
  const people = choices.map((choice) => {
    let error = choice.error;
    if (choice.signer) {
      const other = signers.get(choice.signer);
      if (other)
        error = new GroupMemberError(choice.address, 'duplicate-signer', other);
      else signers.set(choice.signer, choice.address);
    }
    return {
      address: choice.address,
      name: name(choice.address),
      checking: !error && !choice.signer,
      reason: error && problem(error, address, name),
      error,
    };
  });
  function retry(target: string) {
    setChoices((old) =>
      old.map((item) =>
        item.address === target ? { address: target, name: item.name } : item
      )
    );
  }
  function remove(target: string) {
    setChoices((old) =>
      old
        .filter((item) => item.address !== target)
        .map((item) =>
          item.error?.other === target
            ? { address: item.address, name: item.name }
            : item
        )
    );
  }
  function add({ address: target, name: label }: RecipientOption) {
    setChoices((old) =>
      old.length >= MAX_GROUP_MEMBERS || old.some((c) => c.address === target)
        ? old
        : [...old, { address: target, name: label }]
    );
  }
  function mark(error: GroupMemberError) {
    setChoices((old) =>
      old.map((item) =>
        item.address === error.account
          ? { ...item, signer: undefined, error }
          : item
      )
    );
  }
  const blocking =
    people.find((p) => p.reason) ?? people.find((p) => p.checking);
  return {
    people,
    choices,
    accounts,
    blocking,
    retry,
    remove,
    add,
    mark,
    full: people.length >= MAX_GROUP_MEMBERS,
    valid: ready && people.length > 1 && !blocking,
  };
}
