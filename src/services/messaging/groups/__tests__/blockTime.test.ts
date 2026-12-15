import './reads';
import { blockTime, proposalWindow } from '../blockTime';
import { NetworkService } from '@/services/network';
import { clearGroupSession } from '../session';
afterEach(() => {
  clearGroupSession();
  jest.restoreAllMocks();
});
it('places a live window at the tip and a scheduled one at the chosen time', async () => {
  expect(proposalWindow(70, 3, 100)).toEqual({
    window: 1,
    firstValid: 70n,
    lastValid: 1070n,
  });
  expect(proposalWindow(70, 3, 100, 3600100)).toEqual({
    window: 2,
    firstValid: 270n,
    lastValid: 1270n,
  });
  expect(() => proposalWindow(70, 3, 100, 3600099)).toThrow();
  expect(() => proposalWindow(70, 3, 100, 100 + 7 * 86400000 + 1)).toThrow();
});
it('uses two headers once per session and falls back on a read failure', async () => {
  const headerOnly = jest.fn();
  const block = jest.fn((round: bigint) => ({
    headerOnly: (value: boolean) => {
      headerOnly(value);
      return {
        do: async () => ({
          block: { header: { timestamp: BigInt(round) * 3n } },
        }),
      };
    },
  }));
  const getLastRound = jest.fn().mockResolvedValue(12345n);
  jest.spyOn(NetworkService, 'getInstance').mockReturnValue({
    getLastRound,
    getAlgodClient: () => ({ block }),
  } as unknown as NetworkService);
  expect(await Promise.all([blockTime(), blockTime()])).toEqual([3, 3]);
  expect(
    block.mock.calls
      .flat()
      .map(Number)
      .sort((a, b) => a - b)
  ).toEqual([2345, 12345]);
  expect(headerOnly.mock.calls).toEqual([[true], [true]]);
  clearGroupSession();
  getLastRound.mockRejectedValueOnce(Error('offline'));
  expect(await blockTime()).toBe(2.74);
});
