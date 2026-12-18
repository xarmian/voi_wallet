import { StyleSheet } from 'react-native';
import type { TestInstance } from 'test-renderer';
import { wallpaper } from '@/constants/themes';

export function expectNoticeSurface(
  box: TestInstance,
  edge: string,
  fill: string
) {
  expect(box).toHaveStyle({ borderColor: edge, borderWidth: 2 });

  // The outer background sits below the glass. Check the actual paint layer.
  const layers = box.queryAll((node) => {
    const style = StyleSheet.flatten(node.props.style);
    return (
      style?.position === 'absolute' &&
      style.backgroundColor != null &&
      style.backgroundColor !== wallpaper.clear
    );
  });
  expect(
    layers.map((layer) => StyleSheet.flatten(layer.props.style).backgroundColor)
  ).toEqual([fill]);
}
