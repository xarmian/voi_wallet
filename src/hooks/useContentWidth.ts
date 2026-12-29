import { useWindowDimensions } from 'react-native';
import { MAX_CONTENT_WIDTH } from '@/constants/layout';

export function contentWidthFor(windowWidth: number): number {
  return Math.min(windowWidth, MAX_CONTENT_WIDTH);
}

export function useContentWidth(): number {
  return contentWidthFor(useWindowDimensions().width);
}

/** The space on each side of the centered content column; 0 on a phone. */
export function useSideSpace(): number {
  const { width } = useWindowDimensions();
  return (width - contentWidthFor(width)) / 2;
}

/** Style that runs a bar in the column to the window edges and keeps its content in place; undefined on a phone. */
export function useFullWidthBar(paddingHorizontal: number) {
  const side = useSideSpace();
  return side > 0
    ? { marginHorizontal: -side, paddingHorizontal: paddingHorizontal + side }
    : undefined;
}
