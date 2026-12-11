import { AccountMetadata, AccountType } from '@/types/wallet';
import type { RekeyInfo } from '@/services/network';
import { ledgerTransportService } from '@/services/ledger/transport';

export type RekeyState =
  | { status: 'loading' }
  | { status: 'error' }
  | {
      status: 'loaded';
      isRekeyed: boolean;
      authAddress?: string;
      canSign: boolean;
      // Set only by useRekeyState, when the signing address has a REKEYED
      // record whose own key has not been confirmed present or absent;
      // canSign is false meanwhile.
      custodyUnconfirmed?: true;
    };

/**
 * Signing authority from chain state (TASK-425 U5 removed the rekeyManager copy):
 * STANDARD or FALCON membership suffices; LEDGER requires a connected/available device;
 * REMOTE_SIGNER signs via QR. No persisted authAddress/canSign is consulted.
 * `ownKeyIds` names the REKEYED records whose own secret was probed present;
 * the sync store read can't probe and passes none, so it reads a retained
 * REKEYED signer as not signing (TASK-425 U3), and useRekeyState, which the
 * display uses, then probes that signer itself.
 */
export function deriveRekeyState(
  address: string,
  info: RekeyInfo,
  accounts: AccountMetadata[],
  ownKeyIds: ReadonlySet<string> = new Set()
): Exclude<RekeyState, { status: 'loading' }> {
  if (info.unavailable) return { status: 'error' };
  const authAddress = info.isRekeyed ? info.authAddress : undefined;
  const signingAddress = info.isRekeyed ? authAddress : address;
  const matches = accounts.filter((a) => a.address === signingAddress);
  // A post-quantum record signs for itself and for accounts rekeyed to it.
  // Falcon readiness can't be read here (sync); the signing route gates it.
  let canSign = matches.some(
    (a) =>
      a.type === AccountType.STANDARD ||
      a.type === AccountType.FALCON ||
      (a.type === AccountType.REKEYED && ownKeyIds.has(a.id))
  );
  if (!canSign) {
    const ledger = matches.find((a) => a.type === AccountType.LEDGER);
    if (ledger?.type === AccountType.LEDGER) {
      const connected = ledgerTransportService.getConnectedDevice();
      canSign =
        connected?.id === ledger.deviceId ||
        ledgerTransportService
          .getDevices()
          .some((d) => d.id === ledger.deviceId);
    } else {
      canSign = matches.some((a) => a.type === AccountType.REMOTE_SIGNER);
    }
  }
  return { status: 'loaded', isRekeyed: info.isRekeyed, authAddress, canSign };
}

/** Device availability can change independently of wallet metadata/balances. */
export function subscribeRekeySigner(listener: () => void): () => void {
  const unsubscribe = [
    ledgerTransportService.on('deviceDiscovered', listener),
    ledgerTransportService.on('deviceUpdated', listener),
    ledgerTransportService.on('deviceRemoved', listener),
    ledgerTransportService.on('connected', listener),
    ledgerTransportService.on('disconnected', listener),
  ];
  return () => unsubscribe.forEach((off) => off());
}
