import { useContentWidth } from '@/hooks/useContentWidth';
import React, { useState } from 'react';
import { Text, type TextProps, useWindowDimensions } from 'react-native';
import { useEnlargedText } from '@/hooks/useEnlargedText';

/**
 * The text a `Text` lays out: its string and number children, including those
 * of nested `Text` and `WholeWordText` elements, in order. `null` when a child is anything else.
 */
function textContent(children: React.ReactNode): string | null {
  if (
    children === null ||
    children === undefined ||
    typeof children === 'boolean'
  ) {
    return '';
  }
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    let text = '';
    for (const child of children) {
      const part = textContent(child as React.ReactNode);
      if (part === null) return null;
      text += part;
    }
    return text;
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(children)) {
    if (children.type !== Text && children.type !== WholeWordText) return null;
    return textContent(children.props.children);
  }
  return null;
}

/**
 * Letters of scripts that separate words with spaces: ASCII letters and
 * digits, Latin with diacritics (without the multiplication and division
 * signs), Greek and Cyrillic. Text in other scripts, such as Chinese and
 * Japanese, may break between any two characters, and punctuation never
 * belongs to a word, so neither counts.
 */
function isWordCharacter(char: string) {
  return /[A-Za-z0-9\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f\u0370-\u03ff\u0400-\u052f\u1e00-\u1fff]/.test(
    char
  );
}

export function splitsWord(
  lines: readonly { text: string }[],
  source: string | null
): boolean {
  let cursor = 0;
  for (let i = 0; i < lines.length; i++) {
    const { text } = lines[i];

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
  const { fontScale } = useWindowDimensions();
  const width = useContentWidth();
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
