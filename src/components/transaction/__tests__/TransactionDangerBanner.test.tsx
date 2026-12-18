import React from 'react';
import { expectNoticeSurface } from '@/components/common/__tests__/expectNoticeSurface';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { lightTheme, darkTheme } from '@/constants/themes';
import type { DangerItem } from '@/utils/transactionDangers';
import TransactionDangerBanner from '../TransactionDangerBanner';

let mockTheme = lightTheme;
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: mockTheme }),
}));

const cases: [DangerItem, string][] = [
  [
    { kind: 'rekey', target: 'B' },
    'REKEYS A: signing authority is transferred to B. Whoever controls that address controls the account.',
  ],
  [
    { kind: 'closeAccount', target: 'B' },
    'CLOSES A: its entire remaining balance is sent to B.',
  ],
  [
    { kind: 'closeAsset', target: 'B' },
    'CLOSES OUT an asset held by A: the entire remaining asset balance is sent to B.',
  ],
  [
    { kind: 'clawback', assetId: 12n, from: 'C', target: 'B' },
    'CLAWBACK: A uses its clawback authority over asset #12 to take holdings from C and send them to B.',
  ],
  [
    { kind: 'assetAuthority', assetId: 12n, role: 'manager', target: 'B' },
    'A gives the manager authority of asset #12 to B.',
  ],
  [
    { kind: 'assetAuthorityRemoved', assetId: 12n, role: 'freeze' },
    'A permanently REMOVES the freeze authority of asset #12.',
  ],
  [{ kind: 'assetDestroy', assetId: 12n }, 'A DESTROYS asset #12.'],
  [
    { kind: 'chatKey' },
    'CHANGES THE CHAT KEY of A: the key others use to send you messages. If this key is not yours, someone else can read messages sent to you, and you cannot.',
  ],
];

it.each([lightTheme, darkTheme])(
  'keeps every operation legible inside a strong danger edge in $mode mode',
  async (theme) => {
    mockTheme = theme;
    const screen = await render(
      <TransactionDangerBanner
        dangers={cases.map(([item], txnIndex) => ({
          ...item,
          sender: 'A',
          txnIndex,
        }))}
        acknowledged={false}
        onToggleAcknowledged={jest.fn()}
      />
    );
    expect(
      screen.getByText('Dangerous operation — review carefully')
    ).toBeVisible();
    expectNoticeSurface(
      screen.getByText('Dangerous operation — review carefully').parent!
        .parent!,
      theme.colors.error,
      theme.mode === 'dark'
        ? theme.colors.error + '27'
        : theme.colors.errorLight
    );
    cases.forEach(([, copy], i) => {
      const line = screen.getByText(`Transaction ${i + 1}: ${copy}`);
      expect(line).toBeVisible();
      const edge = StyleSheet.flatten(line.parent!.props.style);
      expect(edge.borderColor).toBe(theme.colors.error);
      expect(edge.borderWidth).toBeGreaterThanOrEqual(2);
      expect(
        StyleSheet.flatten(line.props.style).fontSize
      ).toBeGreaterThanOrEqual(theme.typography.body.fontSize);
    });
  }
);
