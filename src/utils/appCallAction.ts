import { OnApplicationComplete } from 'algosdk';

export function appCallAction(
  onComplete: number = OnApplicationComplete.NoOpOC,
  appIndex: bigint
): string {
  switch (onComplete) {
    case OnApplicationComplete.NoOpOC:
      return appIndex === 0n ? 'Create app' : 'Call';
    case OnApplicationComplete.OptInOC:
      return 'Opt in';
    case OnApplicationComplete.CloseOutOC:
      return 'Close out';
    case OnApplicationComplete.ClearStateOC:
      return 'Clear state';
    case OnApplicationComplete.UpdateApplicationOC:
      return 'Update app';
    case OnApplicationComplete.DeleteApplicationOC:
      return 'Delete app';
    default:
      return `Unknown action (${onComplete})`;
  }
}
