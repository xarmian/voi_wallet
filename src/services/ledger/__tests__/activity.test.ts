import { getLedgerActivity, withLedgerActivity } from '../activity';
import { ledgerTransportService } from '../transport';

jest.mock('../transport', () => ({
  ledgerTransportService: { disconnect: jest.fn(async () => {}) },
}));

it.each(['prompt', 'outer signal'])(
  'aborts once from the %s and clears the activity',
  async (source) => {
    const outer = new AbortController();
    await withLedgerActivity(
      'chat-key',
      'dev',
      async (signal) => {
        const activity = getLedgerActivity()!;
        expect(Object.isFrozen(activity)).toBe(true);
        expect(activity.step).toBe('first');
        expect(signal.aborted).toBe(false);
        if (source === 'prompt') activity.cancel();
        else outer.abort();
        expect(signal.aborted).toBe(true);
        activity.cancel();
        outer.abort();
        expect(ledgerTransportService.disconnect).toHaveBeenCalledTimes(1);
      },
      outer.signal
    );
    expect(getLedgerActivity()).toBeNull();
  }
);

it('never disconnects a newer activity when an older prompt is canceled', async () => {
  await withLedgerActivity('sign', 'one', async (older) => {
    const previous = getLedgerActivity()!;
    await withLedgerActivity('sign', 'two', async (newer) => {
      previous.cancel();
      expect(older.aborted).toBe(true);
      expect(newer.aborted).toBe(false);
      expect(getLedgerActivity()?.deviceId).toBe('two');
      expect(ledgerTransportService.disconnect).not.toHaveBeenCalled();
    });
  });
});
