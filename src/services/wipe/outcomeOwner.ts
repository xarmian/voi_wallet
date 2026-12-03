/**
 * TASK-593: who reports the outcome of a wipe that several callers share.
 * wipeAllLocalData returns the running wipe to a second caller, so the lock
 * screen's Delete Everything, the recovery screen's Reset and the boot's join
 * can all wait on one wipe. Exactly one caller reports it: the latest claim,
 * made by a user press or by the boot when it starts the wipe itself.
 * Dependency-free, so any caller can import it without loading native storage.
 */

let latestClaim = 0;

/**
 * Claim the outcome of the wipe a caller is about to start or join. Call it
 * just before wipeAllLocalData(). The returned function is true until a later
 * claim is made: a claim makes every earlier claim's function false.
 * - The lock screen's press and the boot gate their reports (notice, re-check,
 *   navigation) on it. The boot claims only a wipe it starts itself; a boot
 *   that joins a wipe already running does not claim and reports nothing.
 * - The recovery screen claims only so that an earlier claim (the lock
 *   screen's) stops reporting. It relies on its own attempt check instead of
 *   the returned function, because the two screens never render together.
 */
export const claimWipeOutcome = (): (() => boolean) => {
  latestClaim += 1;
  const mine = latestClaim;
  return () => latestClaim === mine;
};
