import React from 'react';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { act, render } from '@testing-library/react-native';
import {
  createNavigationContainerRef,
  createNavigatorFactory,
  NavigationContainer,
  StackRouter,
  useNavigationBuilder,
  type ParamListBase,
} from '@react-navigation/native';
import type { NativeStackNavigatorProps } from '@react-navigation/native-stack';
import { getNetworkConfig } from '@/services/network/config';
import { MESSAGING_SCREENS } from '../tabVisibility';

// Keep the actual screen registrations and router. Stub the screen bodies
// and unrelated native dependencies loaded by the other stacks.
function StackNavigator(props: NativeStackNavigatorProps) {
  const { state, descriptors, NavigationContent } = useNavigationBuilder(
    StackRouter,
    props
  );
  return (
    <NavigationContent>
      {descriptors[state.routes[state.index].key].render()}
    </NavigationContent>
  );
}
const source = readFileSync(resolve(__dirname, '../AppNavigator.tsx'), 'utf8');
for (const [, path] of source.matchAll(/from '(@\/[^']+)'/g)) {
  jest.doMock(
    path,
    () =>
      function Screen() {
        return null;
      }
  );
}
jest.doMock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: React.PropsWithChildren) => children,
}));
jest.doMock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: createNavigatorFactory(StackNavigator),
}));
jest.doMock('@react-navigation/bottom-tabs', () => ({
  createBottomTabNavigator: () => ({}),
}));
jest.doMock('react-native-gesture-handler', () => ({}));
jest.doMock('@gorhom/bottom-sheet', () => ({}));
jest.doMock('../useStackAnimation', () => ({
  useStackAnimation: () => ({ push: 'none' }),
}));
jest.doMock('../serviceBootstrap', () => ({}));
jest.doMock('../useRemoteSignerReady', () => ({}));
let active = 'voi-mainnet';
jest.doMock('@/store/networkStore', () => ({
  useCurrentNetworkConfig: () => getNetworkConfig(active),
}));

it('drops Chat and keeps FriendsList on an in-flow switch to Algorand', async () => {
  const { FriendsStackNavigator } = require('../AppNavigator');
  const ref = createNavigationContainerRef<ParamListBase>();
  const tree = () => (
    <NavigationContainer ref={ref}>
      <FriendsStackNavigator />
    </NavigationContainer>
  );
  const view = await render(tree());
  await act(async () => ref.navigate('Chat', { friendAddress: 'A' }));
  expect(ref.getCurrentRoute()?.name).toBe('Chat');
  const before = ref.getRootState()!.routeNames;
  active = 'algorand-mainnet';
  await view.rerender(tree());
  expect(ref.getRootState()!.routes.map((r) => r.name)).toEqual([
    'FriendsList',
  ]);
  expect(ref.getRootState()!.routeNames).toEqual([
    'FriendsList',
    'AddFriend',
    'FriendProfile',
  ]);
  expect(before).toEqual(
    expect.arrayContaining([...MESSAGING_SCREENS, 'MyProfile'])
  );
});
