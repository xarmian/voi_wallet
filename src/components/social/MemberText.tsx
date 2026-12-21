import React from 'react';
import { Text, type TextProps } from 'react-native';
import { spokenNames } from '@/utils/friendLabel';

// Only for plain text composed with member labels, including system lines.
export function MemberText({ children, ...props }: TextProps) {
  const text = React.Children.toArray(children).join('');
  return (
    <Text
      {...props}
      accessibilityLabel={text.includes('“') ? spokenNames(text) : undefined}
    >
      {children}
    </Text>
  );
}
