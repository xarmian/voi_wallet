import { type Friend, InvalidNicknameError } from '@/types/social';
import { formatAddress } from './address';
import { canonicalAddress } from './canonicalAddress';
import { stripDappText } from './dappText';

export type AddressLabelKind = 'nickname' | 'envoi' | 'address';
export interface AddressLabel {
  kind: AddressLabelKind;
  text: string;
  envoiName?: string;
  nameService?: 'Envoi' | 'NFD' | null;
  short: string;
  address: string;
}
export const NICKNAME_MAX = 32;

export function addFriendHint(service: AddressLabel['nameService']): string {
  return service
    ? `Add friends by ${service} name or address.`
    : 'Add friends by address.';
}

export function parseNickname(input?: string): string | undefined {
  const value = stripDappText(input).replace(/\s+/g, ' ').trim();
  if (!value) return undefined;
  // Both address checks need a more specific error than the length limit.
  if (canonicalAddress(value))
    throw new InvalidNicknameError("Nicknames can't be an address.");
  if (/[A-Z2-7]{58}/i.test(value))
    throw new InvalidNicknameError("Nicknames can't look like an address.");
  if (Array.from(value).length > NICKNAME_MAX)
    throw new InvalidNicknameError('Nicknames can be up to 32 characters.');
  if (/["“”]/.test(value))
    throw new InvalidNicknameError("Nicknames can't contain quotation marks.");
  if (/^[A-Z2-7]{3,8}\s*(\.\.\.|\u2026)\s*[A-Z2-7]{3,8}$/i.test(value))
    throw new InvalidNicknameError(
      "Nicknames can't look like a shortened address."
    );
  if (/[.\uFF0E\u2024\u3002\uFE52][\p{L}\p{N}]+$/u.test(value))
    throw new InvalidNicknameError(
      "Nicknames can't end like .voi or .algo names."
    );
  return value;
}

/**
 * Whether typed recipient text is part of a saved nickname (case ignored).
 * Such text stays on the device: no name search or lookup sends it.
 */
export function matchesNickname(
  friends: readonly Pick<Friend, 'nickname'>[],
  text: string
): boolean {
  const term = text.trim().toLowerCase();
  return (
    !!term && friends.some((f) => f.nickname?.toLowerCase().includes(term))
  );
}

export function safeNetworkName(name?: string | null): string | undefined {
  if (!name || /[“”]/.test(name)) return undefined;
  return stripDappText(name) || undefined;
}

type NameFields = Pick<
  Friend,
  'envoiName' | 'nameAddress' | 'dismissedNameAddress'
>;
export function verifiedEnvoiName(f: NameFields): string | undefined {
  return f.nameAddress || f.dismissedNameAddress
    ? undefined
    : safeNetworkName(f.envoiName);
}

export function matchingFriends<
  T extends Pick<
    Friend,
    | 'address'
    | 'nickname'
    | 'envoiName'
    | 'nameAddress'
    | 'dismissedNameAddress'
  >,
>(friends: readonly T[], text: string, limit = 5): T[] {
  const term = text.trim().toLowerCase();
  if (!term || limit <= 0) return [];

  const matches: T[] = [];
  for (const friend of friends) {
    if (
      friend.nickname?.toLowerCase().includes(term) ||
      verifiedEnvoiName(friend)?.toLowerCase().includes(term) ||
      friend.address.toLowerCase().includes(term)
    ) {
      matches.push(friend);
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

export function friendLabel(
  f:
    | (NameFields &
        Pick<Friend, 'nickname'> &
        Pick<AddressLabel, 'nameService'>)
    | undefined,
  address: string
): AddressLabel {
  const envoiName = f && verifiedEnvoiName(f);
  const short = formatAddress(address);
  return {
    kind: f?.nickname ? 'nickname' : envoiName ? 'envoi' : 'address',
    text: f?.nickname || envoiName || short,
    envoiName,
    nameService: f?.nameService,
    short,
    address,
  };
}

export function labelText(label: AddressLabel): string {
  return label.kind === 'nickname' ? `“${label.text}”` : label.text;
}

export function addressAccessibilityLabel(label: AddressLabel): string {
  if (label.kind !== 'nickname')
    return label.kind === 'address'
      ? label.short
      : `${label.text}, ${label.short}`;
  return [
    label.text,
    'your nickname',
    label.envoiName &&
      `${label.nameService ?? 'Envoi'} name ${label.envoiName}`,
    `address ${label.short}`,
  ]
    .filter(Boolean)
    .join(', ');
}

// For sentences that include one or more already formatted member labels.
// Network names cannot contain these delimiters.
export function spokenNames(text: string): string {
  return text.replace(/“([^“”]+)”/g, '$1, your nickname');
}

// Native alerts read their visible copy and have no separate spoken label.
export function alertNames(text: string): string {
  return text.replace(/“[^“”]+”/g, '$& (your nickname)');
}
