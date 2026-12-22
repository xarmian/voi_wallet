/**
 * Why importing a recovery phrase didn't put the key back into the rekeyed
 * account that already holds the phrase's address. In a module of its own, so
 * the phrase import can tell it apart without loading the wallet service.
 */

/** The vault was locked, or changed, before the key was written. */
export const REKEYED_KEY_REPAIR_LOCKED_COPY =
  "The wallet locked, so this account's key wasn't added. Unlock it, then import the phrase again.";
/** The key slot holds another key, or something that doesn't open. */
export const REKEYED_KEY_REPAIR_SLOT_OCCUPIED_COPY =
  "This phone already stores something else for this account, so its key wasn't added.";
/** The record changed, or its stored details don't match it. */
export const REKEYED_KEY_REPAIR_NOT_ELIGIBLE_COPY =
  "This account's details on this phone couldn't be used, so its key wasn't added.";
/** A check failed or timed out, or a write before the key's did. */
export const REKEYED_KEY_REPAIR_SKIPPED_COPY =
  "This account couldn't be checked safely, so its key wasn't added. Try again later.";
/** The key was written, or may have been, and wasn't read back as this one. */
export const REKEYED_KEY_REPAIR_UNCONFIRMED_COPY =
  "Couldn't confirm that this account's key was added. Close and reopen the app, then import the phrase again to check.";

/**
 * `refused`: no key was added. `unconfirmed`: a key write was made whose
 * result isn't known. The message is for the user.
 */
export class RekeyedKeyRepairError extends Error {
  constructor(
    message: string,
    public readonly outcome: 'refused' | 'unconfirmed'
  ) {
    super(message);
    this.name = 'RekeyedKeyRepairError';
  }
}
