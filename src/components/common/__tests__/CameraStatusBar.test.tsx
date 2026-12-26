import React from 'react';
import { View } from 'react-native';
import { act, render } from '@testing-library/react-native';
import {
  createNavigationContainerRef,
  NavigationContainer,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { CameraStatusBar } from '../CameraStatusBar';

// The styles of the mounted status bars.
const mockShown: string[] = [];
jest.mock('react-native/Libraries/Components/StatusBar/StatusBar', () => {
  const { useEffect } = jest.requireActual('react');
  const StatusBar = (props: { barStyle: string }) => {
    useEffect(() => {
      mockShown.push(props.barStyle);
      return () => {
        mockShown.splice(mockShown.indexOf(props.barStyle), 1);
      };
    }, [props.barStyle]);
    return null;
  };
  return { __esModule: true, default: StatusBar };
});

type Routes = { Camera: undefined; Next: undefined };
const Stack = createNativeStackNavigator<Routes>();

afterEach(() => resetCoverForTests());

async function open() {
  const ref = createNavigationContainerRef<Routes>();
  await render(
    <NavigationContainer ref={ref}>
      <Stack.Navigator>
        <Stack.Screen name="Camera" component={CameraStatusBar} />
        <Stack.Screen name="Next" component={View} />
      </Stack.Navigator>
    </NavigationContainer>
  );
  return ref;
}

it('shows a light status bar while the camera is in front', async () => {
  await open();
  expect(mockShown).toEqual(['light-content']);
});

it('gives the status bar back to the lock screen and takes it again after the unlock', async () => {
  await open();
  await act(async () => setCovered(true));
  expect(mockShown).toEqual([]);
  await act(async () => setCovered(false));
  expect(mockShown).toEqual(['light-content']);
});

it('gives the status bar back to a screen opened from the camera', async () => {
  const ref = await open();
  await act(async () => ref.navigate('Next'));
  expect(mockShown).toEqual([]);
  await act(async () => ref.goBack());
  expect(mockShown).toEqual(['light-content']);
});
