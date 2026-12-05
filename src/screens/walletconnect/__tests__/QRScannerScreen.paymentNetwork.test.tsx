import React from 'react';
import { act, render } from '@testing-library/react-native';
import QRScannerScreen from '../QRScannerScreen';
import { NetworkId } from '@/types/network';

let mockOnSuccess: (uri: string) => Promise<void>;
jest.mock('@/components/walletconnect/QRScanner', () => ({
  __esModule: true,
  default: ({ onSuccess }: { onSuccess: typeof mockOnSuccess }) => {
    mockOnSuccess = onSuccess;
    return null;
  },
}));

const address = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ';
it.each([
  ['algorand', '31566704', NetworkId.ALGORAND_MAINNET],
  ['voi', '302190', NetworkId.VOI_MAINNET],
  ['perawallet', '31566704', undefined],
])(
  'passes the stated network from a %s payment QR',
  async (scheme, asset, networkId) => {
    const navigate = jest.fn();
    await render(
      <QRScannerScreen
        navigation={{ navigate } as never}
        route={{ key: 'scanner', name: 'QRScanner' } as never}
      />
    );
    await act(async () =>
      mockOnSuccess(`${scheme}://${address}?asset=${asset}`)
    );
    const params = navigate.mock.calls[0][1].params.params;
    expect(params).toMatchObject({ recipient: address, asset });
    if (networkId) expect(params.networkId).toBe(networkId);
    else expect(params).not.toHaveProperty('networkId');
  }
);
