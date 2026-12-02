/**
 * Default label for a new standard account the user left unnamed:
 * "Account N", where N starts after the existing accounts and steps past any
 * number another account already carries as its label, so two accounts never
 * share a default name.
 *
 * `existingLabels` holds one entry per account in the wallet (missing labels
 * included, so the count stays right).
 */
export function nextNumberedAccountLabel(
  existingLabels: readonly (string | null | undefined)[]
): string {
  const taken = new Set(
    existingLabels
      .filter((label): label is string => typeof label === 'string')
      .map((label) => label.trim().toLowerCase())
  );
  let n = existingLabels.length + 1;
  while (taken.has(`account ${n}`)) n += 1;
  return `Account ${n}`;
}
