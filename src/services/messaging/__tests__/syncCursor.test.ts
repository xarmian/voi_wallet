import { computeSyncCursor, isImpossibleCursor } from '../syncCursor';

describe('isImpossibleCursor', () => {
  it.each([
    [500, 100, true],
    [100, 500, false],
    [100, 100, false],
    [null, 100, false],
    [0, 100, false],
    [500, null, false],
    [500.5, 100, false],
    [500, 100.5, false],
    [Number.MAX_SAFE_INTEGER + 1, 100, false],
    [500, Number.MIN_SAFE_INTEGER - 1, false],
  ] as const)(
    'checks saved id %s against newest id %s',
    (saved, newest, expected) => {
      expect(isImpossibleCursor(saved, newest)).toBe(expected);
    }
  );
});

describe('computeSyncCursor', () => {
  describe('advance only on a complete or page-capped drain from an ingestion-ordered source', () => {
    it('leaves the cursor untouched when the drain stalled (cursor stopped advancing)', () => {
      // A broken source: contiguity is not guaranteed, so nothing past the
      // current cursor may be claimed as fetched.
      expect(
        computeSyncCursor({
          previous: 1000,
          stop: 'stalled-cursor',
          maxId: 5000,
        })
      ).toBe(1000);
    });

    it('advances to the greatest id fetched when the drain stopped at the page cap', () => {
      // The drain is oldest-first on a unique ascending id, so a cap stop has
      // fetched every row up to maxId (a contiguous prefix). Not advancing
      // here wedges the sync: every poll would refetch the same prefix.
      expect(
        computeSyncCursor({ previous: 1000, stop: 'page-cap', maxId: 5000 })
      ).toBe(5000);
    });

    it('leaves the cursor untouched for a source with no ingestion id (indexer fallback)', () => {
      expect(
        computeSyncCursor({ previous: 1000, stop: 'complete', maxId: null })
      ).toBe(1000);
    });

    it('keeps a null cursor when nothing advanceable is available', () => {
      expect(
        computeSyncCursor({ previous: null, stop: 'complete', maxId: null })
      ).toBe(null);
    });
  });

  describe('complete drain from MIMIR', () => {
    it('advances to the greatest ingestion id fetched', () => {
      expect(
        computeSyncCursor({ previous: 1000, stop: 'complete', maxId: 1300 })
      ).toBe(1300);
    });

    it('sets the first cursor when none existed', () => {
      expect(
        computeSyncCursor({ previous: null, stop: 'complete', maxId: 1300 })
      ).toBe(1300);
    });

    it('never moves backwards', () => {
      expect(
        computeSyncCursor({ previous: 1300, stop: 'complete', maxId: 1200 })
      ).toBe(1300);
    });

    it('holds steady when a steady-state poll fetched nothing newer', () => {
      // maxId falls back to the caller's cursor when no rows were drained.
      expect(
        computeSyncCursor({ previous: 1300, stop: 'complete', maxId: 1300 })
      ).toBe(1300);
    });
  });

  describe('late-indexed row with a lower round but higher id (watermark race)', () => {
    it('advances the cursor to the late row’s higher id so it is not skipped', () => {
      // Cursor had advanced to id 2000 (round 200). A row is then indexed at an
      // earlier round (150) but a higher id (3000); the next drain fetches it
      // and the cursor advances past it.
      expect(
        computeSyncCursor({ previous: 2000, stop: 'complete', maxId: 3000 })
      ).toBe(3000);
    });
  });
});
