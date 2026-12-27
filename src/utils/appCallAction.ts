import { OnApplicationComplete } from 'algosdk';

const ACTIONS: Record<number, string> = {
  [OnApplicationComplete.NoOpOC]: 'Call',
  [OnApplicationComplete.OptInOC]: 'Opt in',
  [OnApplicationComplete.CloseOutOC]: 'Close out',
  [OnApplicationComplete.ClearStateOC]: 'Clear state',
  [OnApplicationComplete.UpdateApplicationOC]: 'Update app',
  [OnApplicationComplete.DeleteApplicationOC]: 'Delete app',
};

/**
 * What an application call does, in words. App index 0 creates an app, and a
 * creation can carry any action too: both are named, so it never reads as an
 * operation on an existing app.
 */
export function appCallAction(
  onComplete: number | undefined,
  appIndex: bigint
): string {
  const code = onComplete ?? OnApplicationComplete.NoOpOC;
  const action = ACTIONS[code] ?? `Unknown action (${code})`;
  if (appIndex !== 0n) return action;
  return code === OnApplicationComplete.NoOpOC
    ? 'Create app'
    : `Create app, with action: ${action}`;
}
