/**
 * TASK-593: claimWipeOutcome decides which caller reports a shared wipe.
 */
import { claimWipeOutcome } from '../outcomeOwner';

describe('claimWipeOutcome', () => {
  test('the newest claim is the owner', () => {
    const isOwner = claimWipeOutcome();
    expect(isOwner()).toBe(true);
  });

  test('a later claim makes every earlier claim a non-owner, and the newest stays owner', () => {
    const first = claimWipeOutcome();
    const second = claimWipeOutcome();
    expect(first()).toBe(false);
    expect(second()).toBe(true);

    const third = claimWipeOutcome();
    expect(first()).toBe(false);
    expect(second()).toBe(false);
    expect(third()).toBe(true);
  });

  test('a claim that lost ownership never gets it back', () => {
    const first = claimWipeOutcome();
    claimWipeOutcome();
    expect(first()).toBe(false);
    expect(first()).toBe(false);
  });
});
