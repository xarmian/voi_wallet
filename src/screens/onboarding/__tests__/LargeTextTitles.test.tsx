import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { lightTheme } from '@/constants/themes';
import { wordFitMultiplier } from '@/hooks/useEnlargedText';
import MnemonicBackupFlow from '@/components/wallet/MnemonicBackupFlow';
import CreateWalletScreen from '../CreateWalletScreen';
import OnboardingScreen from '../OnboardingScreen';

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 375,
    height: 812,
    scale: 3,
    fontScale: mockFontScale,
  }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-reanimated', () => {
  const mock = jest.requireActual('react-native-reanimated/mock');
  return { ...mock, __esModule: true, default: mock.default ?? mock };
});
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: require('react-native').View,
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/account/RemovedAccountNoticeHost', () => () => null);
jest.mock(
  '@/components/account/FoundAccountsOnboardingNotice',
  () => () => null
);
jest.mock('@/components/wallet/MnemonicDisplay', () => () => null);
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/hooks/useCreateAccountDraft', () => ({
  useCreateAccountDraft: () => ({ setMnemonic: jest.fn() }),
}));
jest.mock('@/services/wallet', () => ({
  WalletService: { generateWallet: () => ({ mnemonic: '' }) },
}));

const contentWidth = 375 - 2 * lightTheme.spacing.lg;
const recoveryTitle = 'Your Recovery Phrase';

it.each([
  {
    heading: 'wallet creation',
    title: recoveryTitle,
    width: contentWidth,
    screen: () => <CreateWalletScreen navigation={{} as never} />,
  },
  {
    heading: 'welcome',
    title: 'Welcome to Voi Wallet',
    width: contentWidth,
    screen: () => <OnboardingScreen navigation={{} as never} />,
  },
  {
    heading: 'backup',
    title: recoveryTitle,
    width: 375 - 2 * 20 - 40,
    screen: () => (
      <MnemonicBackupFlow mnemonic="" onBackupConfirmed={jest.fn()} />
    ),
  },
  {
    heading: 'backup with a back button',
    title: 'Backup New Account',
    width: 375 - 2 * 20 - 40 - 40,
    screen: () => (
      <MnemonicBackupFlow
        mnemonic=""
        onBackupConfirmed={jest.fn()}
        onBack={jest.fn()}
        title="Backup New Account"
      />
    ),
  },
])(
  'fits the $heading title only when enlarged',
  async ({ title, width, screen }) => {
    mockFontScale = 1;
    const view = await render(screen());
    expect(view.getByText(title).props.maxFontSizeMultiplier).toBeUndefined();

    mockFontScale = 3.1;
    await view.rerender(screen());
    const { props } = view.getByText(title);
    const { fontSize } = StyleSheet.flatten(props.style);
    expect(props.maxFontSizeMultiplier).toBe(
      wordFitMultiplier(title, fontSize, width)
    );
    expect(props.numberOfLines).toBeUndefined();
  }
);
