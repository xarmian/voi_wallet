import { useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import {
  FreshAuthPrompter,
  FreshAuthReason,
  registerFreshAuthPrompter,
} from '@/services/secure/freshAuth';

const copy: Record<FreshAuthReason, { title: string; message: string }> = {
  propose_group_change: {
    title: 'Propose Member Change',
    message: "Authenticate to propose this change to the group's members.",
  },
  approve_group_change: {
    title: 'Approve Member Change',
    message: "Authenticate to approve this change to the group's members.",
  },
  approve_group_payment: {
    title: 'Approve Payment',
    message: 'Authenticate to approve this payment from the group.',
  },
  propose_group_payment: {
    title: 'Propose Payment',
    message: 'Authenticate to propose this payment from the group.',
  },
  reveal_recovery_phrase: {
    title: 'Show Recovery Phrase',
    message: 'Authenticate to view your recovery phrase.',
  },
  verify_backup: {
    title: 'Verify Backup',
    message: 'Authenticate to verify your recovery phrase.',
  },
  export_backup: {
    title: 'Create Backup',
    message: 'Authenticate to create an encrypted wallet backup.',
  },
  export_private_key: {
    title: 'Export Private Key',
    message: 'Authenticate to export this private key.',
  },
  scan_found_accounts: {
    title: 'Accounts Found on This Device',
    message: 'Authenticate to check the accounts found on this device.',
  },
  restore_found_account: {
    title: 'Restore Account',
    message: 'Authenticate to restore this account.',
  },
  remove_found_account: {
    title: 'Remove Key',
    message: 'Authenticate to remove this key from the device.',
  },
};

/**
 * Answers fresh-auth requests while the calling component is mounted; the most
 * recently mounted caller is asked. The caller renders UnifiedAuthModal with
 * the returned props.
 */
export function useFreshAuthPrompt() {
  const [active, setActive] = useState<{
    reason: FreshAuthReason;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const pendingResolveRef = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    let mounted = true;
    const prompter: FreshAuthPrompter = (reason, signal) =>
      new Promise((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          appStateSubscription?.remove?.();
          resolve(ok);
          pendingResolveRef.current = null;
          if (mounted) setActive(null);
        };
        const onAbort = () => finish(false);
        const appStateSubscription = AppState.addEventListener(
          'change',
          (state: AppStateStatus) => {
            // 'background' only: on iOS the Face ID system sheet itself moves
            // the app to 'inactive', so cancelling on 'inactive' would kill the
            // biometric prompt this modal opens.
            if (state === 'background') finish(false);
          }
        );
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) finish(false);
        else {
          pendingResolveRef.current = finish;
          setActive({ reason, resolve: finish });
        }
      });
    const unregister = registerFreshAuthPrompter(prompter);
    return () => {
      mounted = false;
      pendingResolveRef.current?.(false);
      unregister();
    };
  }, []);

  const promptCopy = active ? copy[active.reason] : undefined;
  const cancel = () => active?.resolve(false);
  return {
    open: !!active,
    cancel,
    props: {
      visible: !!active,
      purpose: 'export_keys' as const,
      title: promptCopy?.title,
      message: promptCopy?.message,
      onSuccess: () => active?.resolve(true),
      onCancel: cancel,
    },
  };
}
