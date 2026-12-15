import fs from 'fs';
import path from 'path';

const root = path.resolve(__dirname, '../../..');
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' ? [] : sources(file);
    return /\.[jt]sx?$/.test(entry.name) && !entry.name.includes('.test.')
      ? [file]
      : [];
  });
}
it.each([
  ['signGroupApproval', 'services/secure/keyManager.ts'],
  ['sendProposalNote', 'services/messaging/groups/send.ts'],
])('limits %s to its definition and the group actions', (name, definition) => {
  const hits = sources(root)
    .filter((file) => fs.readFileSync(file, 'utf8').includes(name))
    .map((file) => path.relative(root, file))
    .sort();
  expect(hits).toEqual(
    ['services/messaging/groups/approve.ts', definition].sort()
  );
});
