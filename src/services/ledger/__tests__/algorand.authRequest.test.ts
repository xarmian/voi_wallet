import nacl from 'tweetnacl';
import { DisconnectedDevice, TransportStatusError } from '@ledgerhq/errors';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import {
  LedgerAccountError,
  LedgerAppNotOpenError,
  LedgerUserRejectedError,
} from '@/types/wallet';
import { ledgerAlgorandService } from '../algorand';
import { isLedgerSigningInProgress } from '../signingState';
import { hex, v1, vectors, statuses } from './authVectors';

const mockSend = jest.fn();
jest.mock('../transport', () => ({
  ledgerTransportService: { getTransport: () => ({ send: mockSend }) },
}));
const signature = nacl.sign.detached(
  new Uint8Array(Buffer.from(vectors[0].message, 'hex')),
  makeAccount('auth').sk
);
const sign = () => ledgerAlgorandService.signAuthRequest(v1);
const ok = () => Buffer.from([0x90, 0]);
let logs: jest.SpyInstance[];
let reply: Buffer;
beforeEach(() => {
  logs = (['log', 'warn', 'error'] as const).map((name) =>
    jest.spyOn(console, name).mockImplementation(() => {})
  );
  reply = Buffer.concat([Buffer.from(signature), ok()]);
  mockSend.mockReset().mockImplementation(async (cla, _ins, p1) => {
    if (cla === 0xb0)
      return Buffer.from('\x01\x08Algorand\x052.7.4\x01\x02\x90\x00', 'binary');
    return p1 === 2 ? reply : ok();
  });
});
afterEach(() => {
  const output = JSON.stringify(logs.map((spy) => spy.mock.calls));
  jest.restoreAllMocks();
  expect(isLedgerSigningInProgress()).toBe(false);
  for (const sensitive of [
    hex(signature),
    Buffer.from(signature).toString('base64'),
    hex(v1.data),
    'APDU Response',
    JSON.stringify([...signature]).slice(1, -1),
  ])
    expect(output.includes(sensitive)).toBe(false);
});
it('verifies the app, sends exactly V1, and clears the transport buffer', async () => {
  const sig = await sign();
  expect(nacl.verify(sig, signature)).toBe(true);
  expect(mockSend.mock.calls[0]).toEqual([0xb0, 1, 0, 0]);
  expect(
    mockSend.mock.calls
      .slice(1)
      .map(([cla, ins, p1, p2, data]) =>
        hex(Uint8Array.of(cla, ins, p1, p2, data.length, ...data))
      )
  ).toEqual(vectors[0].apdus);
  expect(reply.subarray(0, 64).some(Boolean)).toBe(false);
});
function failAt(position: number, error: Error) {
  const send = mockSend.getMockImplementation()!;
  mockSend.mockImplementation((...args) =>
    mockSend.mock.calls.length === position + 1
      ? Promise.reject(error)
      : send(...args)
  );
}
describe.each([1, 2, 3])('APDU %i', (position) => {
  it.each(statuses)('stops on %i', async (sw, code) => {
    failAt(position, new TransportStatusError(sw));
    const expected =
      code === 'LEDGER_USER_REJECTED'
        ? LedgerUserRejectedError
        : code === 'LEDGER_APP_NOT_OPEN'
          ? LedgerAppNotOpenError
          : LedgerAccountError;
    const result = sign();
    await expect(result).rejects.toBeInstanceOf(expected);
    await expect(result).rejects.toMatchObject({ code });
    expect(mockSend).toHaveBeenCalledTimes(position + 1);
  });
});
it('stops on disconnect', async () => {
  failAt(2, new DisconnectedDevice());
  await expect(sign()).rejects.toThrow();
  expect(mockSend).toHaveBeenCalledTimes(3);
});
it('refuses short signatures', async () => {
  reply = Buffer.concat([Buffer.from(signature.slice(1)), ok()]);
  await expect(sign()).rejects.toMatchObject({
    code: 'LEDGER_INVALID_SIGNATURE_LENGTH',
  });
  expect(reply.subarray(0, 63).some(Boolean)).toBe(false);
});
