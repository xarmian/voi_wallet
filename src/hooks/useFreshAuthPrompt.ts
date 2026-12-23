import { useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import {
  FreshAuthPrompter,
  FreshAuthReason,
  registerFreshAuthPrompter,
} from '@/services/secure/freshAuth';

/**
 * What each reason asks for. The group reasons sign, so they keep the modal's
 * signing purpose and its Confirm step; the others go straight on, and the
 * system prompt shows the same message as the modal.
 */
const prompts: Record<
  FreshAuthReason,
  {
    purpose: 'sign_transaction' | 'export_keys';
    title: string;
    message: string;
  }
> = {
  propose_group_change: {
    purpose: 'sign_transaction',
    title: 'Propose Member Change',
    message: "Authenticate to propose this change to the group's members.",
  },
  approve_group_change: {
    purpose: 'sign_transaction',
    title: 'Approve Member Change',
    message: "Authenticate to approve this change to the group's members.",
  },
  approve_group_payment: {
    purpose: 'sign_transaction',
    title: 'Approve Payment',
    message: 'Authenticate to approve this payment from the group.',
  },
  propose_group_payment: {
    purpose: 'sign_transaction',
    title: 'Propose Payment',
    message: 'Authenticate to propose this payment from the group.',
  },
  reveal_recovery_phrase: {
    purpose: 'export_keys',
    title: 'Your recovery phrase',
    message: 'Unlock to show your recovery phrase',
  },
  verify_backup: {
    purpose: 'export_keys',
    title: 'Quick check',
    message: 'Unlock to check your recovery phrase',
  },
  export_backup: {
    purpose: 'export_keys',
    title: 'Back up your wallet',
    message: 'Unlock to create your backup file',
  },
  export_private_key: {
    purpose: 'export_keys',
    title: 'Transfer to Airgap',
    message: "Unlock to show this account's key as a QR code",
  },
  scan_found_accounts: {
    purpose: 'export_keys',
    title: 'Accounts found on this device',
    message: 'Unlock to check the accounts found on this device',
  },
  restore_found_account: {
    purpose: 'export_keys',
    title: 'Restore account',
    message: 'Unlock to restore this account',
  },
  remove_found_account: {
    purpose: 'export_keys',
    title: 'Remove key',
    message: 'Unlock to remove this key from the device',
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

  const prompt = active ? prompts[active.reason] : undefined;
  const cancel = () => active?.resolve(false);
  return {
    open: !!active,
    cancel,
    props: {
      visible: !!active,
      purpose: prompt?.purpose ?? ('export_keys' as const),
      title: prompt?.title,
      message: prompt?.message,
      onSuccess: () => active?.resolve(true),
      onCancel: cancel,
    },
  };
}
