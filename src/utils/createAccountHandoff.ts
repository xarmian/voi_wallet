// Registered only after the quiz, while SecuritySetup holds the phrase.
// The callback tells the mounted create screen that its account was committed.
const commits = new Map<string, () => void>();

export function registerCreateCommit(id: string, onCommit: () => void) {
  commits.set(id, onCommit);
  return () => {
    commits.delete(id);
  };
}

export function completeCreateCommit(id: string | undefined) {
  if (!id) return;
  commits.get(id)?.();
  commits.delete(id);
}
