import { useCallback, useMemo, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { getRekeyStateStrict, useAccounts } from '@/store/walletStore';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { POST_QUANTUM_UNAVAILABLE_COPY } from '@/services/secure/falcon/postQuantum';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { AccountMetadata, AccountType } from '@/types/wallet';
import MessagingService from '@/services/messaging';
import { messagingNetworkId } from '@/services/messaging/messagingNetwork';

type WalletRecord = Pick<AccountMetadata, 'address' | 'type' | 'id'>;

/** What signs for an account on the messaging network now. */
type MessagingSigner =
  /** A software or post-quantum key in this wallet. */
  | 'held'
  | 'ledger'
  | 'ledger-locked'
  /** A post-quantum key, on a device that can't use one. */
  | 'post-quantum-unavailable'
  | 'missing';

/**
 * Check the signing route and local custody. Checking a Ledger route reads
 * the chat key cache without requesting a signature.
 *
 * @throws Error if the rekey state, or whether the key is here, can't be read
 */
async function findMessagingSigner(
  address: string,
  accounts: readonly WalletRecord[]
): Promise<MessagingSigner> {
  const networkId = messagingNetworkId();
  const rekey = await getRekeyStateStrict(address, networkId);
  const route = await SecureKeyManager.resolveSigningRoute(address, networkId);
  // The two reads can disagree, for example when the account is rekeyed
  // between them.
  if (route.rekeyedTo !== rekey.authAddress)
    throw new Error('The signing route is for another rekey state');

  if (route.kind === 'ledger')
    return (await MessagingService.isLedgerChatKeyLocked(address))
      ? 'ledger-locked'
      : 'ledger';
  if (route.kind === 'unavailable')
    return route.reason === POST_QUANTUM_UNAVAILABLE_COPY
      ? 'post-quantum-unavailable'
      : 'missing';
  // The key is on the airgap signer, and chat can't ask for it by QR code.
  if (route.kind === 'remote-signer') return 'missing';

  // A route says which key signs, not that this device has it.
  const signerId =
    route.kind === 'falcon'
      ? route.signingAccountId
      : accounts.find(
          ({ address: at, type }) =>
            at === route.signingAddress &&
            (type === AccountType.STANDARD || type === AccountType.REKEYED)
        )?.id;
  const isHeld =
    !!signerId &&
    (await AccountSecureStorage.probeSecretPresenceStrict(signerId));
  return isHeld ? 'held' : 'missing';
}

/**
 * Whether an account can chat: the key that signs for it on the messaging
 * network must be in this wallet. Its own original key isn't needed.
 */
export function useMessagingSigner(
  account: AccountMetadata | null | undefined
) {
  const accounts = useAccounts();
  const signature = JSON.stringify(
    accounts.map(({ address, type, id }) => ({ address, type, id }))
  );
  const id = account?.id;
  const address = account?.address;
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const identity = JSON.stringify([id, address, signature, attempt]);
  const [result, setResult] = useState<{
    identity: string;
    /** Undefined when it could not be told. */
    signer?: MessagingSigner;
  }>();
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      setResult(undefined);
      if (id && address) {
        findMessagingSigner(address, JSON.parse(signature)).then(
          (signer) => {
            if (!cancelled) setResult({ identity, signer });
          },
          () => {
            if (!cancelled) setResult({ identity });
          }
        );
      }
      return () => {
        cancelled = true;
      };
    }, [id, address, signature, identity])
  );
  const current = result?.identity === identity ? result : undefined;
  const signer = current?.signer;
  const status: 'loading' | 'loaded' | 'error' = !current
    ? 'loading'
    : signer
      ? 'loaded'
      : 'error';
  const unlock = useCallback(async () => {
    if (!address || signer !== 'ledger-locked') return;
    await MessagingService.unlockLedgerChatKey(address);
    retry();
  }, [address, signer, retry]);
  return useMemo(
    () => ({
      status,
      ready: !!signer,
      retry,
      unlock,
      isLedgerLocked: signer === 'ledger-locked',
      isLedgerBacked: signer === 'ledger' || signer === 'ledger-locked',
      isPostQuantumUnavailable: signer === 'post-quantum-unavailable',
      canUseMessaging: signer === 'held' || signer === 'ledger',
    }),
    [status, signer, retry, unlock]
  );
}
