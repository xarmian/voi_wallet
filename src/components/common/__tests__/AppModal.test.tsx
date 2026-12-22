import React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { AppModal } from '../AppModal';

const cover = (next: boolean) => act(async () => setCovered(next));

const mounted = jest.fn();
const unmounted = jest.fn();
function Child() {
  React.useEffect(() => {
    mounted();
    return () => {
      unmounted();
    };
  }, []);
  return <Text>Content</Text>;
}

beforeEach(() => resetCoverForTests());
afterEach(() => resetCoverForTests());

it('hides and unmounts its children while covered, and shows them after', async () => {
  await render(
    <AppModal visible>
      <Child />
    </AppModal>
  );
  expect(screen.getByText('Content')).toBeTruthy();
  expect(mounted).toHaveBeenCalledTimes(1);

  await cover(true);
  expect(screen.queryByText('Content')).toBeNull();
  expect(unmounted).toHaveBeenCalledTimes(1);

  await cover(false);
  expect(screen.getByText('Content')).toBeTruthy();
  expect(mounted).toHaveBeenCalledTimes(2);
});

it('stays hidden through a cover when visible is false', async () => {
  await render(
    <AppModal visible={false}>
      <Child />
    </AppModal>
  );
  expect(screen.queryByText('Content')).toBeNull();
  await cover(true);
  expect(screen.queryByText('Content')).toBeNull();
  await cover(false);
  expect(screen.queryByText('Content')).toBeNull();
});

it('is shown when visible is omitted, except while covered', async () => {
  await render(
    <AppModal>
      <Child />
    </AppModal>
  );
  expect(screen.getByText('Content')).toBeTruthy();
  await cover(true);
  expect(screen.queryByText('Content')).toBeNull();
  await cover(false);
  expect(screen.getByText('Content')).toBeTruthy();
});

it('does not request a close when a cover hides it', async () => {
  const onRequestClose = jest.fn();
  await render(
    <AppModal visible onRequestClose={onRequestClose}>
      <Child />
    </AppModal>
  );
  await cover(true);
  await cover(false);
  expect(onRequestClose).not.toHaveBeenCalled();
});

it('passes its other props to the native Modal', async () => {
  const { container } = await render(
    <AppModal visible transparent animationType="slide" testID="modal">
      <Child />
    </AppModal>
  );
  expect(
    container.queryAll((node) => node.props.testID === 'modal')[0].props
  ).toMatchObject({ transparent: true, animationType: 'slide' });
});
