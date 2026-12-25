/** What a prompt says when the stored PIN or passphrase could not be read. */
type SecretNoun = 'PIN' | 'passphrase';

export const pinUnreadableTitle = (noun: SecretNoun) =>
  `Couldn't Check Your ${noun === 'PIN' ? 'PIN' : 'Passphrase'}`;

export const pinUnreadableText = (noun: SecretNoun) =>
  `Couldn't read the stored ${noun}. Try again in a moment.`;
