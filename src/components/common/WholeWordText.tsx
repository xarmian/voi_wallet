import React, { useState } from 'react';
import { Text, type TextProps, useWindowDimensions } from 'react-native';
import { useEnlargedText } from '@/hooks/useEnlargedText';

function textContent(children: React.ReactNode): string | null {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (
    Array.isArray(children) &&
    children.every(
      (child) => typeof child === 'string' || typeof child === 'number'
    )
  ) {
    return children.join('');
  }
  return null;
}

function isWordCharacter(char: string) {
  return /[A-Za-z0-9\u00c0-\uffff]/.test(char) && !/\s/.test(char);
}

export function splitsWord(
  lines: readonly { text: string }[],
  source: string | null
): boolean {
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    const { text } = lines[i];
    if (i === lines.length - 1 && text.endsWith('…')) return false;

    if (source !== null) {
      // Some layouts omit whitespace at the end of a line.
      if (i > 0 && !source.startsWith(text, cursor)) {
        while (/\s/.test(source.charAt(cursor))) cursor++;
      }
      if (!source.startsWith(text, cursor)) return false;
    }

    if (i > 0) {
      const before =
        source === null
          ? lines[i - 1].text.slice(-1)
          : source.charAt(cursor - 1);
      if (isWordCharacter(before) && isWordCharacter(text.charAt(0))) {
        return true;
      }
    }
    cursor += text.length;
  }
  return false;
}

export function WholeWordText(props: TextProps) {
  const enlarged = useEnlargedText();
  const { fontScale, width } = useWindowDimensions();
  const source = textContent(props.children);
  const key = JSON.stringify([fontScale, width, source]);
  const [fit, setFit] = useState<{ key: string; cap: number | null }>({
    key,
    cap: null,
  });
  if (fit.key !== key) setFit({ key, cap: null });

  if (!enlarged) return <Text {...props} />;

  const limit = props.maxFontSizeMultiplier;
  const maximum =
    limit != null && limit > 0 ? Math.min(fontScale, limit) : fontScale;
  const cap =
    fit.key === key && fit.cap !== null ? Math.min(fit.cap, maximum) : null;
  const current = cap ?? maximum;

  return (
    <Text
      {...props}
      maxFontSizeMultiplier={cap ?? limit}
      onTextLayout={(event) => {
        props.onTextLayout?.(event);
        if (current > 1 && splitsWord(event.nativeEvent.lines, source)) {
          setFit({ key, cap: Math.max(1, current * 0.85) });
        }
      }}
    />
  );
}

export default WholeWordText;
