import React from 'react';
import { BlurView } from 'expo-blur';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import AccountListItem from '../AccountListItem';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';

jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native');
  return { Ionicons: ({ name }: { name: string }) => <Text>{name}</Text> };
});
jest.mock('expo-blur', () => ({ BlurView: jest.fn(() => null) }));
jest.mock('../AccountAvatar', () => {
  const { View } = require('react-native');
  return function Avatar({
    showActiveIndicator,
  }: {
    showActiveIndicator: boolean;
  }) {
    return showActiveIndicator ? <View testID="active-avatar" /> : null;
  };
});
let mockRekeyState: object = { status: 'loading' };
let mockStoreAccounts: AccountMetadata[] = [];
jest.mock('@/store/walletStore', () => ({
  useWalletStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({ wallet: { accounts: mockStoreAccounts } }),
    { getState: () => ({ wallet: { accounts: mockStoreAccounts } }) }
  ),
  useRekeyState: () => mockRekeyState,
  useAccountBalance: () => ({ balance: undefined, isLoading: false }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
  useCurrentNetworkConfig: () => ({ nativeToken: 'VOI' }),
}));

const probe = jest.mocked(AccountSecureStorage.probeSecretPresenceStrict);
const account = (overrides: object = {}): AccountMetadata =>
  ({
    id: 'rekeyed',
    address: 'ORIGINAL_ADDRESS',
    type: AccountType.REKEYED,
    authAddress: 'SIGNER_ADDRESS',
    canSign: false,
    ...overrides,
  }) as AccountMetadata;
const onDelete = jest.fn();
// TASK-424: the list only deletes accounts it found keyless.
const EXPECTED = {
  address: 'ORIGINAL_ADDRESS',
  type: AccountType.REKEYED,
  keyless: true,
};
const row = (metadata: AccountMetadata) => (
  <AccountListItem
    account={metadata}
    isActive={false}
    onSelect={jest.fn()}
    onDelete={onDelete}
  />
);

beforeEach(() => {
  mockRekeyState = { status: 'loading' };
  mockStoreAccounts = [];
  onDelete.mockReset();
  probe.mockReset();
  probe.mockResolvedValue(false);
});

afterEach(() => jest.restoreAllMocks());

it('hides original-owner REKEYED without probing even when the vault says absent', async () => {
  const view = await render(row(account({ originalOwner: true })));
  expect(view.queryByText('trash-outline')).toBeNull();
  expect(probe).not.toHaveBeenCalled();
});

it.each([
  ['absent', false, true],
  ['present', true, false],
  ['error', new Error('vault locked'), false],
] as const)('handles a strict probe %s', async (_name, result, visible) => {
  if (result instanceof Error) probe.mockRejectedValue(result);
  else probe.mockResolvedValue(result);
  const view = await render(row(account()));
  expect(Boolean(view.queryByText('trash-outline'))).toBe(visible);
  expect(probe).toHaveBeenCalledWith('rekeyed');
});

it('hides while pending, then preserves the deletion confirmation and callback', async () => {
  let resolve!: (present: boolean) => void;
  probe.mockReturnValue(new Promise((done) => (resolve = done)));
  const alert = jest.spyOn(Alert, 'alert');
  const view = await render(row(account()));
  expect(view.queryByText('trash-outline')).toBeNull();
  await act(async () => resolve(false));
  await fireEvent.press(view.getByText('trash-outline'));
  expect(alert).toHaveBeenCalledWith(
    'Delete Account',
    expect.any(String),
    expect.any(Array)
  );
  expect(onDelete).not.toHaveBeenCalled();
  await act(async () => {
    await alert.mock.calls[0][2]?.[1].onPress?.();
  });
  expect(onDelete).toHaveBeenCalledWith('rekeyed', EXPECTED);
});

it.each([
  [AccountType.STANDARD, false],
  [AccountType.WATCH, true],
  [AccountType.LEDGER, true],
  [AccountType.REMOTE_SIGNER, true],
])('keeps %s deletion unchanged', async (type, visible) => {
  const view = await render(row(account({ type })));
  expect(Boolean(view.queryByText('trash-outline'))).toBe(visible);
  expect(probe).not.toHaveBeenCalled();
});

it('hides immediately on account change: a stale absent result never applies to the new metadata (reference-bound)', async () => {
  let resolveOld!: (present: boolean) => void;
  probe.mockReturnValueOnce(new Promise((done) => (resolveOld = done)));
  probe.mockReturnValueOnce(new Promise(() => {}));
  const view = await render(row(account()));
  await view.rerender(row(account({ id: 'other' })));
  await act(async () => resolveOld(false));
  expect(view.queryByText('trash-outline')).toBeNull();
});

it('removes a previously allowed action when metadata becomes protected', async () => {
  const metadata = account();
  const alert = jest.spyOn(Alert, 'alert');
  const view = await render(row(metadata));
  expect(view.queryByText('trash-outline')).toBeTruthy();
  await view.rerender(
    row({ ...metadata, originalOwner: true } as AccountMetadata)
  );
  expect(view.queryByText('trash-outline')).toBeNull();
  expect(alert).not.toHaveBeenCalled();
});

// Codex review (U1): a confirmation opened while deletable must not delete an
// account that became protected while the alert was up.
describe('open confirmation re-checks current protection', () => {
  const pressConfirmedDelete = async () => {
    const alert = jest.spyOn(Alert, 'alert');
    return alert;
  };

  it('deletes when the current metadata is still unprotected', async () => {
    const alert = await pressConfirmedDelete();
    const view = await render(row(account()));
    await act(async () => {});
    await fireEvent.press(view.getByText('trash-outline'));
    const destructive = alert.mock.calls[0][2]!.find(
      (b) => b.style === 'destructive'
    )!;
    await act(async () => {
      await destructive.onPress!();
    });
    expect(onDelete).toHaveBeenCalledWith('rekeyed', EXPECTED);
  });

  it('refuses when the account became originalOwner while the alert was open', async () => {
    const alert = await pressConfirmedDelete();
    const view = await render(row(account()));
    await act(async () => {});
    await fireEvent.press(view.getByText('trash-outline'));
    const destructive = alert.mock.calls[0][2]!.find(
      (b) => b.style === 'destructive'
    )!;
    mockStoreAccounts = [account({ originalOwner: true })];
    await act(async () => {
      await destructive.onPress!();
    });
    expect(onDelete).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith(
      'Account not deleted',
      expect.any(String)
    );
  });

  it('refuses when the account changes WHILE the confirm-time probe is pending', async () => {
    const alert = jest.spyOn(Alert, 'alert');
    const view = await render(row(account()));
    await act(async () => {});
    await fireEvent.press(view.getByText('trash-outline'));
    const destructive = alert.mock.calls[0][2]!.find(
      (b) => b.style === 'destructive'
    )!;
    let resolve!: (present: boolean) => void;
    probe.mockReturnValue(new Promise((done) => (resolve = done)));
    let pending!: Promise<void>;
    await act(async () => {
      pending = destructive.onPress!() as Promise<void>;
    });
    mockStoreAccounts = [account({ originalOwner: true })];
    await act(async () => {
      resolve(false);
      await pending;
    });
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('refuses when the confirm-time probe fails', async () => {
    const alert = jest.spyOn(Alert, 'alert');
    const view = await render(row(account()));
    await act(async () => {});
    await fireEvent.press(view.getByText('trash-outline'));
    const destructive = alert.mock.calls[0][2]!.find(
      (b) => b.style === 'destructive'
    )!;
    probe.mockRejectedValue(new Error('keychain'));
    await act(async () => {
      await destructive.onPress!();
    });
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('refuses when the key appeared while the alert was open', async () => {
    const alert = await pressConfirmedDelete();
    const view = await render(row(account()));
    await act(async () => {});
    await fireEvent.press(view.getByText('trash-outline'));
    const destructive = alert.mock.calls[0][2]!.find(
      (b) => b.style === 'destructive'
    )!;
    probe.mockResolvedValue(true);
    await act(async () => {
      await destructive.onPress!();
    });
    expect(onDelete).not.toHaveBeenCalled();
  });
});

// Legacy fields deliberately disagree with the active network snapshot.
it.each(['loading', 'error', 'loaded'])(
  'uses derived signer label (%s)',
  async (status) => {
    mockStoreAccounts = [
      account({ type: AccountType.LEDGER, address: 'CHAIN' }),
    ];
    mockRekeyState = {
      status,
      isRekeyed: true,
      authAddress: 'CHAIN',
      canSign: true,
    };
    const view = await render(
      row(account({ authAddress: 'STALE', canSign: false }))
    );
    expect(Boolean(view.queryByText('Ledger'))).toBe(status === 'loaded');
    expect(view.queryByText('Rekeyed (No Key)')).toBeNull();
  }
);

describe('screen reader row actions', () => {
  const rowElement = (view: Awaited<ReturnType<typeof render>>) =>
    view.findByLabelText(/^Account, /);
  const actionNames = (el: Awaited<ReturnType<typeof rowElement>>) =>
    (el.props.accessibilityActions as { name: string }[]).map((a) => a.name);

  it('offers delete when the trash button is shown', async () => {
    const view = await render(row(account()));
    await view.findByText('trash-outline');
    expect(actionNames(await rowElement(view))).toEqual(['copy', 'delete']);
  });

  it('offers no delete when the trash button is hidden', async () => {
    const view = await render(row(account({ originalOwner: true })));
    expect(view.queryByText('trash-outline')).toBeNull();
    expect(actionNames(await rowElement(view))).toEqual(['copy']);
  });

  it('routes the delete action through the same confirmation as the button', async () => {
    const alert = jest.spyOn(Alert, 'alert');
    const view = await render(row(account()));
    await view.findByText('trash-outline');
    await fireEvent(await rowElement(view), 'accessibilityAction', {
      nativeEvent: { actionName: 'delete' },
    });
    expect(alert).toHaveBeenCalledWith(
      'Delete Account',
      expect.any(String),
      expect.any(Array)
    );
    expect(onDelete).not.toHaveBeenCalled();
    await act(async () => {
      await alert.mock.calls[0][2]?.[1].onPress?.();
    });
    expect(onDelete).toHaveBeenCalledWith('rekeyed', EXPECTED);
  });

  it('gives an inactive row the switch hint', async () => {
    const view = await render(row(account({ type: AccountType.WATCH })));
    expect((await rowElement(view)).props.accessibilityHint).toBe(
      'Switches to this account'
    );
  });

  it('gives the active row no switch hint', async () => {
    const view = await render(
      <AccountListItem
        account={account({ type: AccountType.WATCH })}
        isActive
        onSelect={jest.fn()}
        onDelete={onDelete}
      />
    );
    expect((await rowElement(view)).props.accessibilityHint).toBeUndefined();
  });
});

it('marks the active account and preserves labeled edit and delete actions without blur', async () => {
  const onEdit = jest.fn();
  const alert = jest.spyOn(Alert, 'alert');
  const view = await render(
    <AccountListItem
      account={account()}
      isActive
      onEdit={onEdit}
      onDelete={onDelete}
      onSelect={jest.fn()}
    />
  );
  expect(view.getByTestId('active-avatar')).toBeTruthy();
  expect(BlurView).not.toHaveBeenCalled();
  const edit = view.getByLabelText('Edit account');
  await fireEvent.press(edit);
  expect(onEdit).toHaveBeenCalledWith('rekeyed');
  const remove = view.getByLabelText('Delete account');
  await fireEvent.press(remove);
  expect(onDelete).not.toHaveBeenCalled();
  await act(async () => {
    await alert.mock.calls[0][2]?.[1].onPress?.();
  });
  expect(onDelete).toHaveBeenCalledWith('rekeyed', EXPECTED);
  for (const control of [edit, remove])
    expect(control).toHaveStyle({ minWidth: 44, minHeight: 44 });
});
