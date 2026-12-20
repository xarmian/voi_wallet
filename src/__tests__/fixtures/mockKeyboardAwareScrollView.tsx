import React, { forwardRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import type { RenderResult } from '@testing-library/react-native';
import type KeyboardAwareScrollView from '@/components/common/KeyboardAwareScrollView';

export default forwardRef<
  React.ComponentRef<typeof ScrollView>,
  React.ComponentPropsWithoutRef<typeof KeyboardAwareScrollView>
>(function MockKeyboardAwareScrollView(
  { children, footer, footerTestID, footerStyle, inTabScreen, ...rest },
  ref
) {
  return (
    <>
      <ScrollView {...rest} ref={ref}>
        {children}
      </ScrollView>
      {footer != null && (
        <View testID={footerTestID ?? 'kasv-footer'}>{footer}</View>
      )}
    </>
  );
});

type Element = ReturnType<RenderResult['getByTestId']>;

export function formScroll(child: Element) {
  let node = child;
  while (node.type !== 'RCTScrollView') node = node.parent!;
  return node;
}

export function expectPinnedAction(
  content: Element,
  footer: Element,
  button: Element,
  paddingBottom: number | undefined
) {
  const scroll = formScroll(content);
  expect(footer).toContainElement(button);
  expect(scroll).not.toContainElement(button);
  expect(
    StyleSheet.flatten(scroll.props.contentContainerStyle).paddingBottom
  ).toBe(paddingBottom);
}
