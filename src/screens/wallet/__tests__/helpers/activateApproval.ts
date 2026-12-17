import { fireEvent } from '@testing-library/react-native';

export function activateApproval(target: Parameters<typeof fireEvent>[0]) {
  let button = target;
  while (button.parent && button.props.accessibilityRole !== 'button') {
    button = button.parent;
  }
  return fireEvent(button, 'accessibilityAction', {
    nativeEvent: { actionName: 'activate' },
  });
}
