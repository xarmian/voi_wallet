/** How long messages are opened before other work gets a turn. */
const SLICE_MS = 30;

/** Call between messages: it waits when they have taken a slice of time. */
export function turnTaker(): () => Promise<void> {
  let sliceEnd = Date.now() + SLICE_MS;
  return async () => {
    if (Date.now() < sliceEnd) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    sliceEnd = Date.now() + SLICE_MS;
  };
}
