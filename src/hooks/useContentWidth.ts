import { useWindowDimensions } from 'react-native';
import { MAX_CONTENT_WIDTH } from '@/constants/layout';

export function contentWidthFor(windowWidth: number): number {
  return Math.min(windowWidth, MAX_CONTENT_WIDTH);
}

export function useContentWidth(): number {
  return contentWidthFor(useWindowDimensions().width);
}
