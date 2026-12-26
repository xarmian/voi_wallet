/**
 * The open bottom sheets, and the open native modals a link may close. They
 * draw above every screen and above the WalletConnect review, so whatever a
 * link opens would sit behind them.
 */
const closers = new Set<() => void>();

/** An open sheet adds its close here, and removes it once it has closed. */
export function addOpenSheet(close: () => void): () => void {
  closers.add(close);
  return () => {
    closers.delete(close);
  };
}

/**
 * Closes them for a link or notification tap. Each is a picker or a small form:
 * at most a short text is lost.
 */
export function closeSheets(): void {
  [...closers].forEach((close) => close());
}
