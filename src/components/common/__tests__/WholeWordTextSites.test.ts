import { readFileSync } from 'fs';
import { join } from 'path';

it.each([
  'screens/auth/LockScreen',
  'screens/settings/ChangePinScreen',
  'screens/settings/SecuritySettingsScreen',
  'screens/account/CreateAccountScreen',
  'screens/settings/AboutScreen',
  'components/transaction/TransactionAddressDisplay',
  'screens/wallet/NFTScreen',
  'screens/settings/NotificationSettingsScreen',
  'screens/settings/ExperimentalFeaturesScreen',
  'screens/wallet/TransactionDetailScreen',
  'screens/wallet/RekeyAccountScreen',
  'components/UnifiedTransactionAuthModal',
  'components/remoteSigner/SignerAuthModal',
])('%s imports WholeWordText', (file) => {
  const source = readFileSync(
    join(__dirname, '../../..', file + '.tsx'),
    'utf8'
  );
  expect(source).toMatch(
    /^import WholeWordText from ['"]@\/components\/common\/WholeWordText['"]/m
  );
});
