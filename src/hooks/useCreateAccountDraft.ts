import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '@/navigation/AppNavigator';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  clearAccountSecret,
  storeMnemonicSecret,
} from '@/utils/accountQRParser';
import { registerCreateCommit } from '@/utils/createAccountHandoff';

type Navigation = Pick<
  NativeStackNavigationProp<RootStackParamList>,
  'addListener' | 'dispatch' | 'isFocused'
>;

export function useCreateAccountDraft(
  navigation: Navigation,
  onDiscard: () => void,
  onUnlock?: (setPhrase: (phrase: string) => void) => void
) {
  // JS strings can't be wiped from memory; discard releases our references.
  const [mnemonic, setMnemonic] = useState('');
  const current = useRef('');
  const committed = useRef(false);
  const inFlight = useRef(false);
  const handedOff = useRef(false);
  const generation = useRef(0);
  const secretId = useRef<string | undefined>(undefined);
  const unregister = useRef<(() => void) | undefined>(undefined);
  const callbacks = useRef({ onDiscard, onUnlock });
  useLayoutEffect(() => {
    callbacks.current = { onDiscard, onUnlock };
  }, [onDiscard, onUnlock]);

  const releaseHandoff = () => {
    clearAccountSecret(secretId.current);
    secretId.current = undefined;
    handedOff.current = false;
    unregister.current?.();
    unregister.current = undefined;
  };
  const invalidate = () => {
    generation.current++;
  };
  const replaceMnemonic = (phrase: string) => {
    current.current = phrase;
    committed.current = false;
    setMnemonic(phrase);
  };
  const clear = () => {
    invalidate();
    current.current = '';
    inFlight.current = false;
    releaseHandoff();
    setMnemonic('');
    callbacks.current.onDiscard();
  };

  useEffect(() => {
    const remove = navigation.addListener('beforeRemove', (event) => {
      if (!current.current || committed.current) return;
      event.preventDefault();
      // Once the importer starts, wait for its outcome before allowing an exit.
      if (inFlight.current) return;
      const discard = () => {
        clear();
        navigation.dispatch(event.data.action);
      };
      const title = 'Discard this account?';
      const message = "Its recovery phrase won't be shown again.";
      if (Platform.OS === 'web') {
        if (window.confirm(`${title}\n\n${message}`)) discard();
      } else {
        Alert.alert(title, message, [
          { text: 'Keep', style: 'cancel' },
          { text: 'Discard', style: 'destructive', onPress: discard },
        ]);
      }
    });
    // A fresh draft after a lock waits until this screen is the one shown: one
    // made under SecuritySetup would block the stack reset that follows a
    // commit already in flight.
    let regenerateOnFocus = false;
    const regenerate = () => callbacks.current.onUnlock?.(replaceMnemonic);
    // Back from SecuritySetup: the phrase may be handed off again. A commit
    // still in flight keeps its guard.
    const focus = navigation.addListener('focus', () => {
      if (!committed.current) handedOff.current = false;
      if (regenerateOnFocus) {
        regenerateOnFocus = false;
        regenerate();
      }
    });
    let wasUnlocked = AppLockSignal.isUnlocked();
    let discardedOnLock = false;
    const lock = AppLockSignal.subscribe(() => {
      const unlocked = AppLockSignal.isUnlocked();
      if (wasUnlocked && !unlocked && !committed.current) {
        discardedOnLock = true;
        clear();
      } else if (unlocked && discardedOnLock) {
        discardedOnLock = false;
        if (navigation.isFocused()) regenerate();
        else regenerateOnFocus = true;
      }
      wasUnlocked = unlocked;
    });
    return () => {
      remove();
      focus();
      lock();
      invalidate();
      current.current = '';
      releaseHandoff();
    };
    // The listeners use refs so pending navigation and lock events see the latest draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation]);

  return {
    mnemonic,
    current,
    committed,
    inFlight,
    handedOff,
    generation,
    setMnemonic: replaceMnemonic,
    beginCommit() {
      inFlight.current = true;
    },
    finishCommit() {
      inFlight.current = false;
    },
    markCommitted() {
      committed.current = true;
    },
    clear,
    handoff() {
      releaseHandoff();
      const id = storeMnemonicSecret(current.current);
      secretId.current = id;
      handedOff.current = true;
      unregister.current = registerCreateCommit(id, () => {
        committed.current = true;
      });
      return id;
    },
  };
}
