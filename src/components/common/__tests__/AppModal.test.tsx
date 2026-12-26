import React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { closeSheets } from '@/utils/openSheets';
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

describe('a link', () => {
  const link = () => act(async () => closeSheets());

  it('closes an open modal that says how, by its newest handler', async () => {
    const first = jest.fn();
    const second = jest.fn();
    const { rerender } = await render(<AppModal visible onLink={first} />);
    await rerender(<AppModal visible onLink={second} />);
    await link();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('closes it under the lock cover too, so it is not back after the unlock', async () => {
    const onLink = jest.fn();
    await render(<AppModal visible onLink={onLink} />);
    await cover(true);
    await link();
    expect(onLink).toHaveBeenCalledTimes(1);
  });

  it('leaves a closed or unmounted modal alone', async () => {
    const onLink = jest.fn();
    const { rerender, unmount } = await render(
      <AppModal visible onLink={onLink} />
    );
    await rerender(<AppModal visible={false} onLink={onLink} />);
    await link();
    await rerender(<AppModal visible onLink={onLink} />);
    await unmount();
    await link();
    expect(onLink).not.toHaveBeenCalled();
  });

  it('does not close a modal that does not say how', async () => {
    const onRequestClose = jest.fn();
    await render(<AppModal visible onRequestClose={onRequestClose} />);
    await link();
    expect(onRequestClose).not.toHaveBeenCalled();
  });
});
