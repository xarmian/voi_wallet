import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import SettingsScreen from '../SettingsScreen';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';

let mockActive: AccountMetadata;
let mockAccounts: AccountMetadata[];
const mockDelete = jest.fn();
const mockNavigate = jest.fn();
const mockNavigation = { navigate: mockNavigate, goBack: jest.fn() };
// TASK-478: the found-accounts row reads storage on focus; not under test here.
jest.mock('@/hooks/useFoundAccountsSummary', () => ({
  useFoundAccountsSummary: () => ({
    summary: null,
    error: false,
    reload: jest.fn(),
  }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActive,
  useAccounts: () => mockAccounts,
  useWalletSettings: () => ({}),
  useWalletStore: Object.assign(
    (selector: (state: object) => unknown) =>
      selector({ deleteAccount: mockDelete }),
    { getState: () => ({ wallet: { accounts: mockAccounts } }) }
  ),
}));
jest.mock('@/store/networkStore', () => ({
  useIsCurrentNetworkHealthy: () => true,
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/account/AddAccountModal', () => () => null);
jest.mock('@/components/account/RenameAccountModal', () => () => null);
jest.mock('@/components/network/NetworkIndicator', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
const mockGuard = jest.fn();
jest.mock('@/services/wallet/falconDeletionGuard', () => ({
  falconDeletionRefusal: (...args: unknown[]) => mockGuard(...args),
}));
const mockFindKeyCopy = jest.fn();
jest.mock('@/services/wallet/accountCopies', () => ({
  findKeyCopy: (...args: unknown[]) => mockFindKeyCopy(...args),
}));
const probe = jest.mocked(AccountSecureStorage.probeSecretPresenceStrict);
const account = (overrides: object = {}): AccountMetadata =>
  ({
    id: 'original',
    address: 'ORIGINAL_ADDRESS',
    type: AccountType.REKEYED,
    authAddress: 'SIGNER_ADDRESS',
    originalOwner: false,
    ...overrides,
  }) as AccountMetadata;

beforeEach(() => {
  mockActive = account({ type: AccountType.STANDARD, label: 'Alice' });
  mockAccounts = [mockActive];
  mockDelete.mockReset().mockResolvedValue(undefined);
  probe.mockReset();
  probe.mockResolvedValue(false);
  mockGuard.mockReset().mockResolvedValue(null);
  mockFindKeyCopy.mockReset().mockResolvedValue(null);
});
afterEach(() => jest.restoreAllMocks());

const open = async () => {
  const alert = jest.spyOn(Alert, 'alert');
  const view = await render(<SettingsScreen />);
  await fireEvent.press(view.getByText(/^Delete "/));
  return { view, alert };
};
const pressAlert = async (alert: jest.SpyInstance, title: string) => {
  const buttons = alert.mock.calls.at(-1)?.[2];
  const button = buttons?.find((b: { text: string }) => b.text === title);
  expect(button).toBeDefined();
  await act(async () => {
    await button.onPress?.();
  });
};
const typeDelete = async (
  view: Awaited<ReturnType<typeof render>>,
  text = 'DELETE'
) => {
  await fireEvent.changeText(
    view.getByLabelText('Type DELETE to confirm account deletion'),
    text
  );
};

it.each([
  ['standard', AccountType.STANDARD, false, false, true],
  ['owner', AccountType.REKEYED, true, false, true],
  ['present', AccountType.REKEYED, false, true, true],
  ['ERROR', AccountType.REKEYED, false, new Error('locked'), true],
  ['absent', AccountType.REKEYED, false, false, false],
  ['watch', AccountType.WATCH, false, false, false],
  ['ledger', AccountType.LEDGER, false, false, false],
  ['remote', AccountType.REMOTE_SIGNER, false, false, false],
] as const)(
  '%s selects the required flow',
  async (_name, type, originalOwner, result, protectedAccount) => {
    mockActive = account({ type, originalOwner });
    mockAccounts = [mockActive];
    if (result instanceof Error) probe.mockRejectedValue(result);
    else probe.mockResolvedValue(result);
    const { view, alert } = await open();
    expect(alert.mock.calls[0][0]).toBe(
      protectedAccount ? 'Back up your recovery phrase first' : 'Delete Account'
    );
    if (protectedAccount) {
      await pressAlert(alert, 'I have my phrase');
      expect(mockDelete).not.toHaveBeenCalled();
      await typeDelete(view);
      await fireEvent.press(view.getByLabelText('Delete account'));
    } else await pressAlert(alert, 'Delete');
    // TASK-424: the service re-checks what this flow confirmed.
    expect(mockDelete).toHaveBeenCalledWith('original', {
      address: 'ORIGINAL_ADDRESS',
      type,
      keyless: !protectedAccount,
    });
  }
);

it.each([undefined, false, 'true', true])(
  'uses literal own verification: %s',
  async (backupVerified) => {
    mockActive = account({
      type: AccountType.STANDARD,
      label: 'Alice',
      backupVerified,
    });
    mockAccounts = [
      mockActive,
      account({ id: 'signer', backupVerified: true }),
    ];
    const { alert } = await open();
    const body = alert.mock.calls[0][1];
    expect(body).toContain(
      "Deleting Alice removes its private key from this device. Without its 25-word recovery phrase, you'll permanently lose access to this account."
    );
    expect(
      body?.includes("You haven't confirmed a backup of this phrase yet.")
    ).toBe(backupVerified !== true);
  }
);

// TASK-556: an entered-phrase import is now backupVerified true. Deleting such
// a key-holding account must still warn, offer the phrase, and require the
// typed confirm; only the "haven't confirmed" sentence is dropped.
it.each([
  [true, ''],
  [false, " You haven't confirmed a backup of this phrase yet."],
])(
  'a backupVerified %s key-holding account keeps the full delete guard',
  async (backupVerified, suffix) => {
    mockActive = account({
      type: AccountType.STANDARD,
      label: 'Alice',
      backupVerified,
    });
    mockAccounts = [mockActive];
    const { view, alert } = await open();
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alert.mock.calls[0];
    expect(title).toBe('Back up your recovery phrase first');
    expect(body).toBe(
      "Deleting Alice removes its private key from this device. Without its 25-word recovery phrase, you'll permanently lose access to this account." +
        suffix
    );
    expect(buttons?.map((b) => b.text)).toEqual([
      'Cancel',
      'Show recovery phrase',
      'I have my phrase',
    ]);
    expect(view.queryByTestId('delete-account-modal')).toBeNull();
    await pressAlert(alert, 'I have my phrase');
    expect(mockDelete).not.toHaveBeenCalled();
    expect(view.getByTestId('delete-account-modal')).toBeTruthy();
    expect(view.getByLabelText('Delete account')).toBeDisabled();
    await typeDelete(view);
    await fireEvent.press(view.getByLabelText('Delete account'));
    expect(mockDelete).toHaveBeenCalledWith('original', {
      address: 'ORIGINAL_ADDRESS',
      type: AccountType.STANDARD,
      keyless: false,
    });
  }
);

it('offers the existing phrase handler with the pinned address', async () => {
  const { view, alert } = await open();
  mockActive = account({ id: 'other', address: 'OTHER' });
  await view.rerender(<SettingsScreen />);
  await pressAlert(alert, 'Show recovery phrase');
  expect(mockNavigate).toHaveBeenCalledWith('RecoveryPhrase', {
    accountAddress: 'ORIGINAL_ADDRESS',
  });
  expect(mockDelete).not.toHaveBeenCalled();
});

it('omits phrase access when canShowPhrase is false, and waits for the tap probe', async () => {
  mockActive = account();
  mockAccounts = [mockActive];
  let resolve!: (present: boolean) => void;
  probe.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    })
  );
  const alert = jest.spyOn(Alert, 'alert');
  const view = await render(<SettingsScreen />);
  await fireEvent.press(view.getByText(/^Delete "/));
  expect(alert).not.toHaveBeenCalled();
  await act(async () => resolve(true));
  expect(alert.mock.calls[0][2]?.map((b) => b.text)).toEqual([
    'Cancel',
    'I have my phrase',
  ]);
});

it('requires exact case with trimming, and resets on cancel/back', async () => {
  const { view, alert } = await open();
  await pressAlert(alert, 'Cancel');
  expect(mockDelete).not.toHaveBeenCalled();
  await fireEvent.press(view.getByText(/^Delete "/));
  await pressAlert(alert, 'I have my phrase');
  for (const text of ['wrong', 'delete', 'Delete', '']) {
    await typeDelete(view, text);
    expect(view.getByLabelText('Delete account')).toBeDisabled();
    await fireEvent.press(view.getByLabelText('Delete account'));
  }
  const input = view.getByLabelText('Type DELETE to confirm account deletion');
  expect(input.props.autoCorrect).toBe(false);
  expect(input.props.autoCapitalize).toBe('none');
  await typeDelete(view, ' DELETE ');
  expect(view.getByLabelText('Delete account')).toBeEnabled();
  await fireEvent.press(view.getByLabelText('Cancel account deletion'));
  await fireEvent.press(view.getByText(/^Delete "/));
  await pressAlert(alert, 'I have my phrase');
  expect(view.getByLabelText('Delete account')).toBeDisabled();
  await fireEvent(view.getByTestId('delete-account-modal'), 'requestClose');
  expect(mockDelete).not.toHaveBeenCalled();
});

it('deletes the pinned account after switching active accounts', async () => {
  const { view, alert } = await open();
  await pressAlert(alert, 'I have my phrase');
  mockActive = account({ id: 'other', address: 'OTHER' });
  mockAccounts = [...mockAccounts, mockActive];
  await view.rerender(<SettingsScreen />);
  await typeDelete(view);
  await fireEvent.press(view.getByLabelText('Delete account'));
  expect(mockDelete).toHaveBeenCalledWith('original', {
    address: 'ORIGINAL_ADDRESS',
    type: AccountType.STANDARD,
    keyless: false,
  });
  expect(mockDelete).not.toHaveBeenCalledWith('other', expect.anything());
});

it.each(['removed', 'type', 'address'])(
  'aborts when target is %s',
  async (change) => {
    const { view, alert } = await open();
    await pressAlert(alert, 'I have my phrase');
    mockAccounts =
      change === 'removed'
        ? []
        : [
            account({
              type:
                change === 'type' ? AccountType.WATCH : AccountType.STANDARD,
              address: change === 'address' ? 'CHANGED' : mockActive.address,
            }),
          ];
    await typeDelete(view);
    await fireEvent.press(view.getByLabelText('Delete account'));
    expect(mockDelete).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith(
      'Account not deleted',
      expect.any(String)
    );
  }
);

it('reports deletion failure', async () => {
  mockDelete.mockRejectedValue(new Error('storage failed'));
  const { view, alert } = await open();
  await pressAlert(alert, 'I have my phrase');
  await typeDelete(view);
  await fireEvent.press(view.getByLabelText('Delete account'));
  expect(alert).toHaveBeenLastCalledWith('Delete Failed', 'storage failed');
});

it('runs a rapid double confirmation only once', async () => {
  let finish!: () => void;
  mockDelete.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  const { view, alert } = await open();
  await pressAlert(alert, 'I have my phrase');
  await typeDelete(view);
  const button = view.getByLabelText('Delete account');
  await act(async () => {
    fireEvent.press(button);
    fireEvent.press(button);
  });
  await act(async () => finish());
  expect(mockDelete).toHaveBeenCalledTimes(1);
});

it('a dismissed alert and a finished deletion both leave Delete usable', async () => {
  const { view, alert } = await open();
  const options = alert.mock.calls.at(-1)?.[3] as { onDismiss?: () => void };
  await act(async () => options.onDismiss?.());
  expect(mockDelete).not.toHaveBeenCalled();
  await fireEvent.press(view.getByText(/^Delete "/));
  await pressAlert(alert, 'I have my phrase');
  await typeDelete(view);
  await fireEvent.press(view.getByLabelText('Delete account'));
  expect(mockDelete).toHaveBeenCalledTimes(1);
  await fireEvent.press(view.getByText(/^Delete "/));
  await pressAlert(alert, 'I have my phrase');
  await typeDelete(view);
  await fireEvent.press(view.getByLabelText('Delete account'));
  expect(mockDelete).toHaveBeenCalledTimes(2);
});

it('an unexpected throw during confirmation leaves Delete usable and is reported', async () => {
  const { view, alert } = await open();
  await pressAlert(alert, 'I have my phrase');
  await typeDelete(view);
  // The account vanishes from a broken store read: confirmation throws.
  const accounts = mockAccounts;
  mockAccounts = undefined as unknown as AccountMetadata[];
  await fireEvent.press(view.getByLabelText('Delete account'));
  mockAccounts = accounts;
  // The screen rendered while the list was broken: render the restored one.
  await view.rerender(<SettingsScreen />);
  expect(mockDelete).not.toHaveBeenCalled();
  expect(alert).toHaveBeenLastCalledWith('Delete Failed', expect.any(String));
  await fireEvent.press(view.getByText(/^Delete "/));
  await pressAlert(alert, 'I have my phrase');
  await typeDelete(view);
  await fireEvent.press(view.getByLabelText('Delete account'));
  expect(mockDelete).toHaveBeenCalledTimes(1);
});

it('an unexpected throw before the first alert leaves Delete usable and is reported', async () => {
  // A non-standard account goes through the custody probe at tap time; make
  // the helper itself throw there (it already catches probe rejections).
  mockActive = account({ type: AccountType.REKEYED, label: 'Bob' });
  mockAccounts = [mockActive];
  probe.mockResolvedValue(true);
  const alert = jest.spyOn(Alert, 'alert');
  const view = await render(<SettingsScreen />);
  await act(async () => {});
  const helper = require('@/services/wallet/listDeletionProtection');
  const spy = jest
    .spyOn(helper, 'isListDeletionProtected')
    .mockRejectedValueOnce(new Error('unexpected'));
  await fireEvent.press(view.getByText(/^Delete "/));
  await act(async () => {});
  expect(alert).toHaveBeenLastCalledWith('Delete Failed', expect.any(String));
  spy.mockRestore();
  await fireEvent.press(view.getByText(/^Delete "/));
  await pressAlert(alert, 'I have my phrase');
  await typeDelete(view);
  await fireEvent.press(view.getByLabelText('Delete account'));
  expect(mockDelete).toHaveBeenCalledTimes(1);
});

// TASK-425 U3: opening rekey is not gated by persisted type; the rekey screen
// validates authority for the network chosen there.
it.each([AccountType.WATCH, AccountType.STANDARD, AccountType.REKEYED])(
  'opens rekey for a %s account',
  async (type) => {
    mockActive = account({ type, label: 'Alice' });
    mockAccounts = [mockActive];
    const alert = jest.spyOn(Alert, 'alert');
    const view = await render(<SettingsScreen />);
    await fireEvent.press(view.getByText('Rekey Account'));
    expect(mockNavigate).toHaveBeenCalledWith('RekeyAccount', {
      accountId: 'original',
    });
    expect(alert).not.toHaveBeenCalled();
  }
);

// A post-quantum account's phrase restores it in this app, so its delete
// warning is the standard phrase warning (title, buttons and body) plus one
// sentence: other wallets that restore the phrase show a different account.
// Deletion is still allowed. A standard account keeps its warning exactly.
it.each([
  [true, ''],
  [false, " You haven't confirmed a backup of this phrase yet."],
  [undefined, " You haven't confirmed a backup of this phrase yet."],
])(
  'the delete warning of a post-quantum account is the phrase warning (backupVerified %s)',
  async (backupVerified, unverified) => {
    mockActive = account({
      type: AccountType.FALCON,
      label: 'Alice',
      authAddress: undefined,
      backupVerified,
    });
    mockAccounts = [mockActive];
    const { view, alert } = await open();
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alert.mock.calls[0];
    expect(title).toBe('Back up your recovery phrase first');
    expect(body).toBe(
      "Deleting Alice removes its private key from this device. Without its 25-word recovery phrase, you'll permanently lose access to this account. Its phrase restores it in Voi Wallet, on a device that supports post-quantum accounts. Other wallets that restore this phrase will show a different, empty account." +
        unverified
    );
    expect(buttons?.map((b) => b.text)).toEqual([
      'Cancel',
      'Show recovery phrase',
      'I have my phrase',
    ]);

    await pressAlert(alert, 'I have my phrase');
    expect(mockDelete).not.toHaveBeenCalled();
    await typeDelete(view);
    await fireEvent.press(view.getByLabelText('Delete account'));
    expect(mockDelete).toHaveBeenCalledWith('original', {
      address: 'ORIGINAL_ADDRESS',
      type: AccountType.FALCON,
      keyless: false,
    });
  }
);

it('the delete warning of a standard account is unchanged', async () => {
  mockActive = account({
    type: AccountType.STANDARD,
    label: 'Alice',
    authAddress: undefined,
    backupVerified: true,
  });
  mockAccounts = [mockActive];
  const { alert } = await open();
  const [title, body, buttons] = alert.mock.calls[0];
  expect(title).toBe('Back up your recovery phrase first');
  expect(body).toBe(
    "Deleting Alice removes its private key from this device. Without its 25-word recovery phrase, you'll permanently lose access to this account."
  );
  expect(buttons?.map((b) => b.text)).toEqual([
    'Cancel',
    'Show recovery phrase',
    'I have my phrase',
  ]);
});

describe('an account saved twice', () => {
  beforeEach(() => {
    mockAccounts = [mockActive, account({ id: 'copy', type: mockActive.type })];
  });

  it('gets one plain alert, and the delete names the copy that stays', async () => {
    mockFindKeyCopy.mockResolvedValue('copy');
    const { view, alert } = await open();
    await act(async () => {});
    expect(mockFindKeyCopy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'original' })
    );
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons, options] = alert.mock.calls[0];
    expect(title).toBe('Remove "Alice"?');
    expect(body).toBe(
      'This account is in your wallet twice. Removing this copy keeps the other one and its key.'
    );
    expect(buttons?.map((b) => [b.text, b.style])).toEqual([
      ['Cancel', 'cancel'],
      ['Remove Copy', 'destructive'],
    ]);
    expect(options).toEqual({
      cancelable: true,
      onDismiss: expect.any(Function),
    });

    // Dismissing leaves Delete usable.
    await act(async () => options?.onDismiss?.());
    await fireEvent.press(view.getByText(/^Delete "/));
    await act(async () => {});
    expect(mockDelete).not.toHaveBeenCalled();

    await pressAlert(alert, 'Remove Copy');
    expect(view.queryByTestId('delete-account-modal')).toBeNull();
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith('original', {
      address: 'ORIGINAL_ADDRESS',
      type: AccountType.STANDARD,
      keyless: false,
      keptCopyId: 'copy',
    });
    expect(alert).toHaveBeenLastCalledWith(
      'Copy Removed',
      'Alice has been removed. The other copy is still in your wallet.'
    );
  });

  it('shows a refusal and never retries as a plain delete', async () => {
    mockFindKeyCopy.mockResolvedValue('copy');
    mockDelete.mockRejectedValue(new Error('nothing was deleted'));
    const { alert } = await open();
    await act(async () => {});
    await pressAlert(alert, 'Remove Copy');
    await act(async () => {});
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete.mock.calls[0][1]).toHaveProperty('keptCopyId', 'copy');
    expect(alert).toHaveBeenLastCalledWith(
      'Delete Failed',
      'nothing was deleted'
    );
  });

  it('shows the full warning when no copy is known to hold the key', async () => {
    const { view, alert } = await open();
    await act(async () => {});
    expect(mockFindKeyCopy).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alert.mock.calls[0];
    expect(title).toBe('Back up your recovery phrase first');
    expect(body).toBe(
      "Deleting Alice removes its private key from this device. Without its 25-word recovery phrase, you'll permanently lose access to this account. You haven't confirmed a backup of this phrase yet."
    );
    expect(buttons?.map((b) => b.text)).toEqual([
      'Cancel',
      'Show recovery phrase',
      'I have my phrase',
    ]);
    await pressAlert(alert, 'I have my phrase');
    await typeDelete(view);
    await fireEvent.press(view.getByLabelText('Delete account'));
    expect(mockDelete.mock.calls[0][1]).not.toHaveProperty('keptCopyId');
  });
});

// A post-quantum key that may still control an account is not deleted: the
// guard runs before any confirmation, and the store re-runs it last.
describe('deleting a post-quantum account', () => {
  const pq = () =>
    account({
      id: 'pq',
      address: 'PQ_ADDRESS',
      type: AccountType.FALCON,
      label: 'Savings key',
    });

  it('shows the refusal, naming what it controls, and offers no delete', async () => {
    mockActive = pq();
    mockAccounts = [mockActive];
    mockGuard.mockResolvedValue({
      title: "Can't delete this key",
      message:
        'This post-quantum key signs for Savings (ABCDEF...WXYZ) on Voi.',
      controlled: ['Savings (ABCDEF...WXYZ)'],
    });
    const { view, alert } = await open();
    await act(async () => {});

    expect(mockGuard).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'pq', address: 'PQ_ADDRESS' })
    );
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenLastCalledWith(
      "Can't delete this key",
      'This post-quantum key signs for Savings (ABCDEF...WXYZ) on Voi.'
    );
    expect(view.queryByTestId('delete-account-modal')).toBeNull();
    expect(mockDelete).not.toHaveBeenCalled();

    // Delete stays usable: once the key controls nothing it goes through.
    mockGuard.mockResolvedValue(null);
    await fireEvent.press(view.getByText(/^Delete "/));
    await act(async () => {});
    expect(alert).toHaveBeenLastCalledWith(
      'Back up your recovery phrase first',
      expect.any(String),
      expect.any(Array),
      expect.anything()
    );
  });

  it('a key that controls nothing goes through the usual protected flow', async () => {
    mockActive = pq();
    mockAccounts = [mockActive];
    const { view, alert } = await open();
    await act(async () => {});
    expect(alert.mock.calls[0][0]).toBe('Back up your recovery phrase first');
    await pressAlert(alert, 'I have my phrase');
    await typeDelete(view);
    await fireEvent.press(view.getByLabelText('Delete account'));
    expect(mockDelete).toHaveBeenCalledWith('pq', {
      address: 'PQ_ADDRESS',
      type: AccountType.FALCON,
      keyless: false,
    });
  });

  it('a guard that throws is reported and leaves Delete usable', async () => {
    mockActive = pq();
    mockAccounts = [mockActive];
    mockGuard.mockRejectedValueOnce(new Error('unexpected'));
    const { view, alert } = await open();
    await act(async () => {});
    expect(alert).toHaveBeenLastCalledWith('Delete Failed', expect.any(String));
    await fireEvent.press(view.getByText(/^Delete "/));
    await act(async () => {});
    expect(alert).toHaveBeenLastCalledWith(
      'Back up your recovery phrase first',
      expect.any(String),
      expect.any(Array),
      expect.anything()
    );
  });

  it('is not consulted for any other kind of account', async () => {
    const { alert } = await open();
    await act(async () => {});
    expect(alert).toHaveBeenCalled();
    expect(mockGuard).not.toHaveBeenCalled();
  });
});

// The guard reads the network and can take seconds: the Delete row shows it
// is working until the guard answers, and nothing else changes.
describe('progress while the post-quantum check runs', () => {
  const pq = () =>
    account({
      id: 'pq',
      address: 'PQ_ADDRESS',
      type: AccountType.FALCON,
      label: 'Savings key',
    });
  const holdGuard = () => {
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    mockGuard.mockReturnValue(
      new Promise((done, fail) => {
        resolve = done;
        reject = fail;
      })
    );
    return {
      resolve: (value: unknown) => resolve(value),
      reject: (error: unknown) => reject(error),
    };
  };

  it('shows the indicator until the guard passes, then the phrase warning', async () => {
    mockActive = pq();
    mockAccounts = [mockActive];
    const guard = holdGuard();
    const { view, alert } = await open();
    await act(async () => {});
    expect(view.getByTestId('delete-account-checking')).toBeTruthy();
    expect(view.getByText('Checking the network…')).toBeTruthy();
    expect(alert).not.toHaveBeenCalled();

    await act(async () => guard.resolve(null));
    await act(async () => {});
    expect(view.queryByTestId('delete-account-checking')).toBeNull();
    expect(view.queryByText('Checking the network…')).toBeNull();
    expect(alert.mock.calls.at(-1)?.[0]).toBe(
      'Back up your recovery phrase first'
    );
  });

  it('clears the indicator before showing a refusal', async () => {
    mockActive = pq();
    mockAccounts = [mockActive];
    const guard = holdGuard();
    const { view, alert } = await open();
    await act(async () => {});
    expect(view.getByTestId('delete-account-checking')).toBeTruthy();

    await act(async () =>
      guard.resolve({
        title: "Can't delete this key",
        message: 'm',
        controlled: [],
      })
    );
    await act(async () => {});
    expect(view.queryByTestId('delete-account-checking')).toBeNull();
    expect(view.queryByText('Checking the network…')).toBeNull();
    expect(alert).toHaveBeenLastCalledWith("Can't delete this key", 'm');
  });

  it('clears the indicator when the guard throws', async () => {
    mockActive = pq();
    mockAccounts = [mockActive];
    const guard = holdGuard();
    const { view, alert } = await open();
    await act(async () => {});
    expect(view.getByTestId('delete-account-checking')).toBeTruthy();

    await act(async () => guard.reject(new Error('unexpected')));
    await act(async () => {});
    expect(view.queryByTestId('delete-account-checking')).toBeNull();
    expect(view.queryByText('Checking the network…')).toBeNull();
    expect(alert).toHaveBeenLastCalledWith('Delete Failed', expect.any(String));
  });

  it('ignores a second press while the check runs', async () => {
    mockActive = pq();
    mockAccounts = [mockActive];
    const guard = holdGuard();
    const { view } = await open();
    await act(async () => {});
    await fireEvent.press(view.getByText(/^Delete "/));
    await act(async () => {});
    expect(mockGuard).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('delete-account-checking')).toBeTruthy();
    await act(async () => guard.resolve(null));
  });

  it('never shows the indicator for another kind of account, even while its key check is pending', async () => {
    mockActive = account({ label: 'Joint' });
    mockAccounts = [mockActive];
    let finishProbe!: (present: boolean) => void;
    probe.mockReturnValue(
      new Promise<boolean>((done) => {
        finishProbe = done;
      })
    );
    const alert = jest.spyOn(Alert, 'alert');
    const view = await render(<SettingsScreen />);
    await act(async () => {});
    // The screen may probe this account on mount: count from the press.
    const probesBefore = probe.mock.calls.length;
    await fireEvent.press(view.getByText(/^Delete "/));
    await act(async () => {});
    expect(probe.mock.calls.length).toBeGreaterThan(probesBefore);
    expect(alert).not.toHaveBeenCalled();
    expect(view.queryByTestId('delete-account-checking')).toBeNull();
    expect(view.queryByText(/^Checking /)).toBeNull();
    await act(async () => finishProbe(false));
    expect(mockGuard).not.toHaveBeenCalled();
  });

  it('keeps showing the check, naming its account, after a switch to another account', async () => {
    const checked = pq();
    const other = account({
      id: 'alice',
      address: 'ALICE_ADDRESS',
      type: AccountType.STANDARD,
      label: 'Alice',
    });
    mockActive = checked;
    mockAccounts = [checked, other];
    const guard = holdGuard();
    const { view, alert } = await open();
    await act(async () => {});
    expect(view.getByText('Checking the network…')).toBeTruthy();

    mockActive = other;
    await view.rerender(<SettingsScreen />);
    expect(view.getByText('Delete "Alice"')).toBeTruthy();
    expect(view.getByTestId('delete-account-checking')).toBeTruthy();
    expect(
      view.getByText('Checking "Savings key" on the network…')
    ).toBeTruthy();
    // Delete is still busy with the first check: a press starts nothing.
    await fireEvent.press(view.getByText('Delete "Alice"'));
    await act(async () => {});
    expect(mockGuard).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();

    mockActive = checked;
    await view.rerender(<SettingsScreen />);
    expect(view.getByText('Checking the network…')).toBeTruthy();
    await act(async () => guard.resolve(null));
    await act(async () => {});
    expect(view.queryByTestId('delete-account-checking')).toBeNull();
    expect(view.queryByText(/^Checking /)).toBeNull();
    expect(alert.mock.calls.at(-1)?.[0]).toBe(
      'Back up your recovery phrase first'
    );
  });
});
