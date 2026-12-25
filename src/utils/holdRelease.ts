/**
 * Whether a finger is still on a hold button.
 *
 * React Native keeps a pressed button as its touch responder until the touch
 * ends. If the button is removed first, that end never arrives and the next
 * tap anywhere is lost, so a screen with a held button should stay until the
 * finger is up.
 */
const touches = new Set<symbol>();
const waiting = new Set<() => void>();

/** Register one touch. The returned function ends it; more calls do nothing. */
export function beginHold(): () => void {
  const touch = Symbol('hold');
  touches.add(touch);
  return () => {
    if (!touches.delete(touch) || touches.size > 0) return;
    for (const release of [...waiting]) release();
  };
}

/**
 * Resolves at once when no touch is registered, else when the last one ends.
 * Never waits longer than `maxMs`, in case the end of a touch is lost.
 */
export function holdReleased(maxMs = 5000): Promise<void> {
  if (touches.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const release = () => {
      clearTimeout(timer);
      waiting.delete(release);
      resolve();
    };
    const timer = setTimeout(release, maxMs);
    waiting.add(release);
  });
}
