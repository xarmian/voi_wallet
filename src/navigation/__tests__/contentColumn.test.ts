import { readFileSync } from 'fs';
import { resolve } from 'path';

it('sets the shared content column on every native stack', () => {
  const source = readFileSync(
    resolve(__dirname, '../AppNavigator.tsx'),
    'utf8'
  );
  const stacks = Array.from(
    source.matchAll(/const (\w+) = createNativeStackNavigator/g),
    ([, name]) => name
  );
  expect(stacks).toHaveLength(6);
  for (const name of stacks) {
    const tag = source.match(new RegExp('<' + name + '\\.Navigator\\b[^>]*>'));
    expect(tag?.[0]).toMatch(
      /screenOptions=[\s\S]*contentStyle:\s*contentColumnStyle\b/
    );
  }
  const {
    contentColumnStyle,
    MAX_CONTENT_WIDTH,
  } = require('@/constants/layout');
  expect(contentColumnStyle).toMatchObject({
    width: '100%',
    maxWidth: MAX_CONTENT_WIDTH,
    alignSelf: 'center',
  });
});
