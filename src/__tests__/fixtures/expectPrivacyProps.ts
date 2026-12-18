import type { TextInputProps } from 'react-native';

const defaults = {
  secureTextEntry: undefined,
  autoCorrect: undefined,
  autoComplete: undefined,
  autoCapitalize: undefined,
  spellCheck: undefined,
  textContentType: undefined,
  importantForAutofill: undefined,
  keyboardType: undefined,
  contextMenuHidden: undefined,
  caretHidden: undefined,
  maxLength: undefined,
  editable: undefined,
  onChangeText: expect.any(Function),
  value: '',
};

export function expectPrivacyProps(
  props: TextInputProps,
  expected: TextInputProps
) {
  const keys = Object.keys(defaults) as (keyof typeof defaults)[];
  expect(
    Object.fromEntries(keys.map((key) => [key, props[key]]))
  ).toStrictEqual({ ...defaults, ...expected });
}
