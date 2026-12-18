import React from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import { render } from '@testing-library/react-native';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { lightTheme } from '@/constants/themes';
import { NFTBackground } from '../NFTBackground';
import { GlassSurface } from '../GlassSurface';
import { GlassCard } from '../GlassCard';
import { BackdropTarget, SafeBlurView } from '../SafeBlurView';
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
      <BackdropTarget.Provider value={{ current: null }}>
        {name === 'GlassSurface' ? (
          <GlassSurface level={2} blur={blur}>
            {content}
          </GlassSurface>
        ) : (
          <SafeBlurView blur={blur}>{content}</SafeBlurView>
        )}
      </BackdropTarget.Provider>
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
  });
});

it.each(['android', 'ios'] as const)(
  'paints one continuous edge around asymmetric corners on %s',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    const shape = {
      borderRadius: 19,
      borderTopLeftRadius: 0,
      borderBottomRightRadius: 6,
    };
    const { container } = await render(
      <GlassSurface level={2} noBlur style={[{ borderRadius: 10 }, shape]} />
    );
    const [panel] = container.queryAll(
      (node) =>
        StyleSheet.flatten(node.props.style)?.borderColor ===
        lightTheme.glassLevels[2].border
    );
    const paint = StyleSheet.flatten(panel.props.style);
    expect(paint.borderWidth).toBeGreaterThan(0);
    expect(paint.borderTopColor).toBeUndefined();
    expect(paint.borderTopWidth).toBeUndefined();
    expect(paint).toMatchObject(shape);
  }
);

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

it.each([
  ['android', false, false, 0],
  ['android', true, false, 1],
  ['android', true, true, 0],
  ['ios', false, false, 1],
  ['ios', false, true, 0],
] as const)(
  'SafeBlurView on %s with target=%s disabled=%s',
  async (os, attached, disabled, count) => {
    jest.replaceProperty(Platform, 'OS', os);
    jest.spyOn(Platform, 'Version', 'get').mockReturnValue(31);
    const target = attached ? { current: null } : undefined;
    const view = await render(
      <BackdropTarget.Provider value={target}>
        <SafeBlurView blur disabled={disabled}>
          <Text>Panel</Text>
        </SafeBlurView>
      </BackdropTarget.Provider>
    );
    expect(view.getByText('Panel')).toBeTruthy();
    const layers = view.queryAllByTestId('blur', {
      includeHiddenElements: true,
    });
    expect(layers).toHaveLength(count);
    if (count) expect(layers[0].props.blurTarget).toBe(target);
  }
);

it.each([
  [true, 0],
  [undefined, 1],
] as const)('GlassCard on iOS with noBlur=%s', async (noBlur, count) => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const view = await render(
    <GlassCard noBlur={noBlur}>
      <Text>Balance</Text>
    </GlassCard>
  );
  expect(view.getByText('Balance')).toBeTruthy();
  expect(
    view.queryAllByTestId('blur', { includeHiddenElements: true })
  ).toHaveLength(count);
});

it('uses solid glass only for unblurred Android surfaces without a custom fill', async () => {
  const material = lightTheme.glassLevels[2];
  async function paintedFill(os: 'ios' | 'android', fill?: string) {
    jest.replaceProperty(Platform, 'OS', os);
    const { container } = await render(<GlassSurface level={2} fill={fill} />);
    const [paint] = container.queryAll(
      (node) =>
        StyleSheet.flatten(node.props.style)?.borderColor === material.border
    );
    return StyleSheet.flatten(paint.props.style).backgroundColor;
  }

  expect(await paintedFill('android')).toBe(material.solidFill);
  expect(await paintedFill('android', lightTheme.colors.surface)).toBe(
    lightTheme.colors.surface
  );
  expect(await paintedFill('ios')).toBe(material.fill);
});
