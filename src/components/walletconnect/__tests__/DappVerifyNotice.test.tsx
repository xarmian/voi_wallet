import React from 'react';
import { render } from '@testing-library/react-native';
import DappVerifyNotice from '../DappVerifyNotice';
import type { VerifyVerdict } from '@/services/walletconnect/verifyContext';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: () =>
    new Proxy({}, { get: () => ({}) }) as Record<string, object>,
}));

const CLAIMED = 'https://claimed.example';
const EVIL = 'https://evil.example';

const show = (verdict: VerifyVerdict, action?: 'connect' | 'sign') =>
  render(
    <DappVerifyNotice
      verdict={verdict}
      claimedUrl={CLAIMED}
      acknowledged={false}
      onToggleAcknowledged={() => {}}
      {...(action ? { action } : {})}
    />
  );

describe('connect copy (the default) is unchanged', () => {
  it.each([undefined, 'connect'] as const)('action %s', async (action) => {
    const mismatch = await show({ kind: 'mismatch', origin: EVIL }, action);
    expect(mismatch.getByText("Website doesn't match")).toBeTruthy();
    expect(
      mismatch.getByText(
        `This request came from ${EVIL}, not ${CLAIMED}. Connect only if you expected this.`
      )
    ).toBeTruthy();

    const unconfirmed = await show({ kind: 'mismatch', origin: '' }, action);
    expect(
      unconfirmed.getByText(
        `WalletConnect couldn't confirm this request came from ${CLAIMED}. Connect only if you expected this.`
      )
    ).toBeTruthy();

    const scam = await show({ kind: 'scam', origin: EVIL }, action);
    expect(scam.getByText('Reported as a scam')).toBeTruthy();
    expect(
      scam.getByText(
        `WalletConnect Verify lists ${EVIL} as a known scam or phishing site. A connected dApp can ask you to sign transactions that empty your accounts.`
      )
    ).toBeTruthy();
    expect(
      scam.getByText('I understand the risk and want to connect anyway.')
    ).toBeTruthy();
    expect(
      scam.getByLabelText('Connect to a site reported as a scam anyway')
    ).toBeTruthy();
  });
});

describe('sign copy changes only the verbs', () => {
  it('mismatch with an origin', async () => {
    const view = await show({ kind: 'mismatch', origin: EVIL }, 'sign');
    expect(view.getByText("Website doesn't match")).toBeTruthy();
    expect(
      view.getByText(
        `This request came from ${EVIL}, not ${CLAIMED}. Sign only if you expected this.`
      )
    ).toBeTruthy();
  });

  it('mismatch without an origin', async () => {
    const view = await show({ kind: 'mismatch', origin: '' }, 'sign');
    expect(
      view.getByText(
        `WalletConnect couldn't confirm this request came from ${CLAIMED}. Sign only if you expected this.`
      )
    ).toBeTruthy();
  });

  it('scam body and checkbox', async () => {
    const view = await show({ kind: 'scam', origin: EVIL }, 'sign');
    expect(view.getByText('Reported as a scam')).toBeTruthy();
    expect(
      view.getByText(
        `WalletConnect Verify lists ${EVIL} as a known scam or phishing site. Signing a request from this site can empty your accounts.`
      )
    ).toBeTruthy();
    expect(
      view.getByText('I understand the risk and want to sign anyway.')
    ).toBeTruthy();
    expect(view.queryByText(/connect anyway/)).toBeNull();
  });

  it.each([{ kind: 'none' }, { kind: 'verified' }] as VerifyVerdict[])(
    'draws nothing for %o',
    async (verdict) => {
      const view = await show(verdict, 'sign');
      expect(view.toJSON()).toBeNull();
    }
  );
});
