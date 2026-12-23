/**
 * What each fresh-auth reason asks the modal for: the reasons that sign keep the
 * signing purpose (and its Confirm step), the others never mention signing.
 */
import { act, renderHook } from '@testing-library/react-native';
import {
  withFreshAuth,
  type FreshAuthReason,
} from '@/services/secure/freshAuth';
import { useFreshAuthPrompt } from '../useFreshAuthPrompt';

type Expected = { purpose: string; title: string; message: string };

// Keyed by FreshAuthReason, so a new reason does not compile until it is here.
const EXPECTED: Record<FreshAuthReason, Expected> = {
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

it.each(Object.entries(EXPECTED) as [FreshAuthReason, Expected][])(
  '%s asks with its own purpose and words',
  async (reason, expected) => {
    const { result } = await renderHook(() => useFreshAuthPrompt());
    let run!: Promise<unknown>;
    await act(async () => {
      run = withFreshAuth(reason, async () => 'done');
    });
    const { visible, purpose, title, message } = result.current.props;
    expect({ visible, purpose, title, message }).toEqual({
      visible: true,
      ...expected,
    });
    if (purpose !== 'sign_transaction') {
      expect(`${title} ${message}`).not.toMatch(
        /transaction|sign|authenticate/i
      );
    }
    await act(async () => result.current.props.onSuccess());
    await expect(run).resolves.toBe('done');
  }
);
