// Checks that query values are decoded exactly once.
import algosdk from 'algosdk';
import { parseArc0090Uri } from '../arc0090Uri';

const ADDRESS = algosdk.generateAccount().addr.toString();

describe.each([
  ['payment', 'label'],
  ['payment', 'note'],
  ['payment', 'xnote'],
  ['keyreg', 'note'],
  ['keyreg', 'xnote'],
  ['appl', 'note'],
  ['appl', 'xnote'],
])('%s %s', (type, field) => {
  it.each(['50% off', '%41', 'Café & Bar'])('preserves %s', (value) => {
    const params = new URLSearchParams();
    if (type !== 'payment') params.set('type', type);
    if (type === 'appl') params.set('app', '123');
    params.set(field, value);

    const query = params.toString();
    if (value.includes('%')) expect(query).toContain('%25');

    const parsed = parseArc0090Uri(`algorand://${ADDRESS}?${query}`);
    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({ type, params: { [field]: value } });
  });
});
