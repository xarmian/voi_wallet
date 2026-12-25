import React from 'react';
import { expectNoticeSurface } from '@/components/common/__tests__/expectNoticeSurface';
import { lightTheme, darkTheme } from '@/constants/themes';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import DappVerifyNotice from '../DappVerifyNotice';
import type { VerifyVerdict } from '@/services/walletconnect/verifyContext';

let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));

const mockIcon = jest.fn(() => null);
jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => mockIcon(),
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

describe.each([lightTheme, darkTheme])(
  'verification notices in $mode mode',
  (theme) => {
    it.each([
      ['scam', 'Reported as a scam', 'error', 'errorLight'],
      ['mismatch', "Website doesn't match", 'warning', 'warningLight'],
    ] as const)(
      'paints the %s tint inside a matching edge',
      async (kind, title, edge, fill) => {
        mockTheme = theme;
        const view = await show({ kind, origin: EVIL });
        expectNoticeSurface(
          view.getByText(title).parent!.parent!,
          theme.colors[edge],
          theme.colors[fill]
        );
      }
    );
  }
);

describe.each([lightTheme, darkTheme])(
  'a website that cannot be verified, in $mode mode',
  (theme) => {
    it.each(['connect', 'sign'] as const)(
      'is a plain notice on the %s review',
      async (action) => {
        mockTheme = theme;
        const view = await show({ kind: 'unverified' }, action);
        const title = view.getByText('Website not verified');
        const body = view.getByText(
          "This kind of connection can't prove which website is asking. The name and address are what the site says about itself."
        );
        expect(StyleSheet.flatten(title.props.style).color).toBe(
          theme.colors.text
        );
        expect(StyleSheet.flatten(body.props.style).color).toBe(
          theme.colors.textSecondary
        );
        // No icon, nothing to press, and none of the verdict colors.
        expect(mockIcon).not.toHaveBeenCalled();
        expect(view.queryByRole('checkbox')).toBeNull();
        const drawn = JSON.stringify(view.toJSON());
        for (const color of [
          'warning',
          'warningLight',
          'error',
          'errorLight',
          'success',
          'successLight',
        ] as const)
          expect(drawn).not.toContain(`"${theme.colors[color]}"`);
      }
    );
  }
);
