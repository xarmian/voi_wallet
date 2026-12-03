/**
 * TASK-593: who reports the outcome of a wipe that several callers share.
 * wipeAllLocalData returns the running wipe to a second caller, so the lock
 * screen's Delete Everything, the recovery screen's Reset and the boot's join
 * can all wait on one wipe. Exactly one of the pressed screens reports it:
 * the latest press. Dependency-free, so either screen can import it without
 * loading native storage.
 */

let latestClaim = 0;

/**
 * Claim the outcome of the wipe a user press is about to start or join. Call it
 * just before wipeAllLocalData(). The returned function is true until a later
 * claim is made; a press reports its outcome (notice, re-check, navigation)
 * only while it is true. The boot's join does not claim: it reports its outcome
 * only for a wipe it started itself.
 */
export const claimWipeOutcome = (): (() => boolean) => {
  latestClaim += 1;
  const mine = latestClaim;
  return () => latestClaim === mine;
};
