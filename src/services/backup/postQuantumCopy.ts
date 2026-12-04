/**
 * What the user reads when a backup's post-quantum accounts stop a restore.
 * Each message says the device was not changed. The "can't use" message is
 * about this device, never about the file: it must not read like a damaged
 * file or a wrong password.
 */

/** A label, or the short form of the address when there is none. */
export function accountName(account: {
  label?: string;
  address: string;
}): string {
  const label =
    typeof account.label === 'string' ? account.label.trim() : undefined;
  if (label) return label;
  const address = typeof account.address === 'string' ? account.address : '';
  return address.length > 10
    ? `${address.slice(0, 6)}...${address.slice(-4)}`
    : address;
}

/**
 * The file is intact, but this device can't use post-quantum accounts (its
 * self-test failed or the native module is missing). Names every account in
 * the file that needs that support.
 */
export function postQuantumUnavailableMessage(
  accounts: { label?: string; address: string }[]
): string {
  const names = accounts.map(accountName).join(', ');
  return (
    'This backup is intact and nothing on this device was changed. ' +
    `It contains post-quantum accounts this device can't use: ${names}. ` +
    'Restore it on a device with post-quantum support.'
  );
}

/** A post-quantum record whose phrase does not derive its address and salt. */
export const POST_QUANTUM_RECORD_MISMATCH =
  "This backup file was not used and nothing on this device was changed. A post-quantum account in it doesn't match its recovery phrase, so the file may be damaged or altered.";

/** A post-quantum record under an envelope that predates them, or the reverse. */
export const POST_QUANTUM_ENVELOPE_MISMATCH =
  'This backup file was not used and nothing on this device was changed. Its post-quantum accounts and its format disagree, so the file may be damaged or altered.';
