import React from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import { render } from '@testing-library/react-native';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { lightTheme } from '@/constants/themes';
import { NFTBackground } from '../NFTBackground';
import { GlassSurface } from '../GlassSurface';
import { SafeBlurView } from '../SafeBlurView';
import { BlurredContainer } from '../BlurredContainer';

jest.mock('expo-blur', () => ({
  BlurTargetView: require('react-native').View,
  BlurView: (props: object) =>
    require('react').createElement(require('react-native').View, {
      ...props,
      testID: 'blur',
    }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));

afterEach(() => {
  jest.restoreAllMocks();
});

describe.each(['GlassSurface', 'SafeBlurView'])('blur rules for %s', (name) => {
  it.each([
    ['android', 30, true, false],
    ['android', 31, true, true],
    ['android', 31, undefined, false],
    ['ios', 26, undefined, true],
  ] as const)('%s %s blur=%s', async (os, version, blur, expected) => {
    jest.replaceProperty(Platform, 'OS', os);
    jest.spyOn(Platform, 'Version', 'get').mockReturnValue(version);
    const content = <Text>Content</Text>;
    const view = await render(
      name === 'GlassSurface' ? (
        <GlassSurface level={2} blur={blur}>
          {content}
        </GlassSurface>
      ) : (
        <SafeBlurView blur={blur}>{content}</SafeBlurView>
      )
    );
    expect(view.getByText('Content')).toBeTruthy();
    const layer = view.queryByTestId('blur', { includeHiddenElements: true });
    if (!expected) expect(layer).toBeNull();
    else {
      expect(layer).toBeTruthy();
      expect(layer?.props.blurMethod).toBe(
        os === 'android' ? 'dimezisBlurViewSdk31Plus' : undefined
      );
    }
  });
});

it('connects Android blur to the backdrop and puts the glass above it', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.spyOn(Platform, 'Version', 'get').mockReturnValue(31);
  const view = await render(
    <NFTBackground>
      <GlassSurface level={3} blur>
        <Text>Accounts</Text>
      </GlassSurface>
    </NFTBackground>
  );
  const blur = view.getByTestId('blur', { includeHiddenElements: true });
  expect(blur.props.blurTarget).toHaveProperty('current');
  expect(blur.props.tint).toBe('light');
  expect(StyleSheet.flatten(blur.props.style)).not.toHaveProperty(
    'backgroundColor'
  );
  const material = lightTheme.glassLevels[3];
  const panels = blur.parent!.queryAll(
    (node) =>
      StyleSheet.flatten(node.props.style)?.backgroundColor === material.fill
  );
  expect(panels).toHaveLength(1);
  expect(blur.parent!.children.indexOf(panels[0])).toBeGreaterThan(
    blur.parent!.children.indexOf(blur)
  );
  expect(StyleSheet.flatten(panels[0].props.style)).toMatchObject({
    borderColor: material.border,
    borderWidth: 1,
    borderTopColor: material.highlight,
  });
});

it('keeps the deprecated blur prop out of app code', () => {
  const offenders: string[] = [];
  function scan(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') scan(path);
      } else if (
        !/\.test\.[jt]sx?$/.test(path) &&
        readFileSync(path, 'utf8').includes('experimentalBlurMethod')
      ) {
        offenders.push(path);
      }
    }
  }
  scan(join(__dirname, '../../..'));
  expect(offenders).toEqual([]);
});

it.each([
  ['ios', 26],
  ['android', 31],
] as const)('mounts no blur view for a list row on %s', async (os, version) => {
  jest.replaceProperty(Platform, 'OS', os);
  jest.spyOn(Platform, 'Version', 'get').mockReturnValue(version);
  const view = await render(
    <>
      <GlassSurface level={2} blur noBlur>
        <Text>Surface</Text>
      </GlassSurface>
      <BlurredContainer disableBlur>
        <Text>Row</Text>
      </BlurredContainer>
    </>
  );
  expect(view.getByText('Row')).toBeTruthy();
  expect(
    view.queryAllByTestId('blur', { includeHiddenElements: true })
  ).toHaveLength(0);
});
