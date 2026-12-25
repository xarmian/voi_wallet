import { readFileSync, readdirSync } from 'fs';
import { join, relative, resolve } from 'path';
const root = resolve(__dirname, '../..');
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.name === '__tests__' || /\.test\./.test(entry.name)) return [];
    return entry.isDirectory()
      ? files(path)
      : /\.[jt]sx?$/.test(path)
        ? [relative(root, path)]
        : [];
  });
}
const source = (file: string) => readFileSync(join(root, file), 'utf8');
it('keeps private labels and friends store imports out of network services and messages', () => {
  const checked = [
    'store/messagesStore.ts',
    ...[
      'messaging',
      'walletconnect',
      'notifications',
      'supabase',
      'realtime',
      'mimir',
      'deeplink',
    ].flatMap((dir) => files(join(root, 'services', dir))),
  ];
  expect(
    checked.filter((file) => /nickname|friendsStore/i.test(source(file)))
  ).toEqual([]);
});
it('keeps nicknames out of friends store logs', () => {
  expect(
    source('store/friendsStore.ts').match(/console\.\w+\([^;]*nickname/gi)
  ).toBeNull();
});
it('limits friends store imports to reviewed modules', () => {
  const allowed = [
    'components/account/AccountRecipientModal.tsx',
    'hooks/useAddressLabel.ts',
    // Reads nicknames only to keep a typed one out of the name service.
    'hooks/useRecipientResolver.ts',
    'screens/social/AddFriendScreen.tsx',
    'screens/social/ChatScreen.tsx',
    'screens/social/FriendProfileScreen.tsx',
    'screens/social/FriendsScreen.tsx',
    'screens/social/GroupInviteScreen.tsx',
    'screens/social/MessagesInboxScreen.tsx',
    'screens/social/useMemberNames.ts',
    'screens/social/useRecipientSearch.ts',
    // Lists friends that match the typed recipient.
    'screens/wallet/SendScreen.tsx',
    'store/groupsStore.ts',
    'store/friendNetworkName.ts',
  ];
  expect(
    files(root).filter(
      (file) =>
        /['"][^'"]*\/friendsStore['"]/.test(source(file)) &&
        !allowed.includes(file)
    )
  ).toEqual([]);
});
