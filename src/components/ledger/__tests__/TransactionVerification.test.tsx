import algosdk from 'algosdk';
import { formatAddress } from '@/utils/address';
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import TransactionVerification from '../TransactionVerification';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/services/nft', () => ({
  NFTService: { getDisplayName: () => 'Ocean' },
}));

const [sender, signer, recipient] = [1, 2, 3].map((byte) =>
  algosdk.encodeAddress(new Uint8Array(32).fill(byte))
);
it.each([true, false])(
  'keeps the glass review complete for a native payment (%s) or ARC-200 app call',
  async (native) => {
    const symbol = native ? 'VOI' : 'TOKEN';
    const view = await render(
      <TransactionVerification
        fromAddress={sender}
        signingAddress={signer}
        recipient={recipient}
        amount="12345.678901"
        assetSymbol={symbol}
        assetId={native ? undefined : 123456789}
        fee={1000}
        total="12345.679901"
        note="Complete transfer note"
        networkToken="VOI"
        networkName="Fixture"
        networkColor={lightTheme.colors.primary}
        isLedgerSigner
        canSign
        isVoiTransaction={native}
      />
    );
    for (const value of [
      'Sending on Fixture',
      'Transaction Details',
      "You're sending",
      `12345.678901 ${symbol}`,
      'From',
      formatAddress(sender),
      'Signing Address',
      formatAddress(signer),
      'Ledger',
      'To',
      formatAddress(recipient),
      'Fee',
      '0.001000 VOI',
      'Note',
      'Complete transfer note',
      'Review and confirm this transaction on your Ledger device when prompted.',
      ...(native ? ['Total', '12345.679901 VOI'] : ['Asset ID: 123456789']),
    ]) {
      const field = view.getByText(value);
      expect(field).toBeVisible();
      expect(field.props.numberOfLines).toBeUndefined();
    }
    expect(
      view.container.queryAll(
        (n) =>
          StyleSheet.flatten(n.props.style)?.backgroundColor ===
          lightTheme.glassLevels[2].fill
      )
    ).toHaveLength(1);
    expect(
      StyleSheet.flatten(view.getByText('Fee').props.style).fontSize
    ).toBeGreaterThanOrEqual(lightTheme.typography.body.fontSize);
  }
);

it('shows 1 NFT with its Asset ID for an ASA NFT', async () => {
  const view = await render(
    <TransactionVerification
      fromAddress={sender}
      recipient={recipient}
      amount="1"
      assetSymbol="Ocean"
      assetId={2001}
      fee={1000}
      isNftTransfer
      nftToken={
        { metadata: { name: 'Ocean' } } as import('@/types/nft').NFTToken
      }
    />
  );
  for (const text of ['1 NFT', 'Ocean', 'Asset ID: 2001'])
    expect(view.getByText(text)).toBeVisible();
});

it('shows no amount for a fee that is not known yet', async () => {
  const view = await render(
    <TransactionVerification
      fromAddress={sender}
      recipient={recipient}
      amount="1"
      assetSymbol="Ocean"
      isNftTransfer
    />
  );
  expect(view.getByText('—')).toBeVisible();
  expect(view.queryByText(/VOI/)).toBeNull();
});
