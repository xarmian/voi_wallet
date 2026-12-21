import { cleanGroupName } from '@/services/messaging/groups/trust';
import { plainQuotes } from '@/utils/dappText';

// Curly quotes mark only the wallet's own private labels, so text other
// people choose never shows them.
describe('plainQuotes', () => {
  it('turns curly double quotes into straight ones', () => {
    expect(plainQuotes('\u201CMom\u201D approved this')).toBe(
      '"Mom" approved this'
    );
  });
  it('leaves other text alone', () => {
    expect(plainQuotes("Dad's group \u2018x\u2019")).toBe(
      "Dad's group \u2018x\u2019"
    );
  });
});

describe('cleanGroupName', () => {
  it('shows a group name chosen with curly quotes in straight quotes', () => {
    expect(cleanGroupName('\u201CMom\u201D')).toBe('"Mom"');
  });
});
