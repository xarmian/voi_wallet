import { readFileSync } from 'fs';
import path from 'path';
import ts from 'typescript';

// Track 71 source write sites across account storage and PIN setup bookkeeping.
// deletePin's four deletes moved onto the bounded wrappers: 43 sites now call
// bounded wrappers, one delegates to saveSecret, and 27 remain raw. The unknown
// journal adds three raw sites (write, late-write repair, reset), excluded from
// that total. Counts prevent a new raw write in an allowed method from passing.
const IN_SCOPE = new Set([
  'saveSecret',
  'saveSecretV2Checked',
  'migrateLegacyAccountDataLocked',
  'writePendingCreateJournal',
  'getAllAccountIds',
  'addToAccountList',
  'removeFromAccountList',
  'saveMetadata',
  'readStoredPinData',
  'getOrCreateSalt',
  'deleteAccountLocked',
  'clearAll',
  'beginWipe',
  'endWipe',
  'deleteSecureKeyVerified',
  'removeAccountMetadataOnly',
  'removeCredentialForForgottenPin',
  'deletePin',
  'clearThrottleConfirmed',
  'writeQuarantineScanLocked',
  'writeFoundNoticeSeenLocked',
]);
const OUT_OF_SCOPE_CLASSIFIED: Record<string, number> = {
  // The unknown-write journal itself uses its own bounded storage operation.
  writeUnknownSnapshot: 2,
  resetUnknownWrites: 1,
  saveThrottle: 1,
  resetThrottle: 1,
  setBiometricEnabled: 1,
  isBiometricEnabled: 1,
  setBiometricSecret: 1,
  clearBiometricSecret: 1,
  setPinTimeout: 2,
  getPinTimeout: 2,
  persistPinCredential: 1,
  dropStalePinCopies: 3,
  addQuarantinedIds: 1,
  removeQuarantinedIds: 2,
  setReconcileRecoveryMarker: 1,
  clearReconcileRecoveryMarker: 1,
  recordUnexplainedRemovalsLocked: 1,
  clearUnexplainedRemoval: 2,
  clearUnexplainedRemovals: 1,
  dropQuarantineRecordsLocked: 2,
  markPinSetupPending: 1,
  clearPinSetupPending: 1,
};
const writeRegex =
  /\b(secureStorage|storage)\.(setItem|deleteItem|removeItem|setItemWithAuth|multiSet|multiRemove)\(/g;

function sites(file: string) {
  const source = readFileSync(path.join(__dirname, '..', file), 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const methods: { name: string; start: number; end: number }[] = [];
  function visit(node: ts.Node): void {
    if (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) {
      methods.push({
        name: node.name?.getText(ast) ?? '',
        start: node.getStart(ast),
        end: node.end,
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const nameAt = (at: number) =>
    methods
      .filter((m) => m.start <= at && m.end > at)
      .sort((a, b) => a.end - a.start - (b.end - b.start))[0]?.name ??
    '(top level)';
  return {
    raw: [...source.matchAll(writeRegex)].map((m) => nameAt(m.index!)),
    bounded: [
      ...source.matchAll(
        /this\.bounded(?:SecureSet|SecureDelete|StorageSet|StorageRemove)\(/g
      ),
    ].map((m) => nameAt(m.index!)),
    delegated: [
      ...source.matchAll(/this\.saveSecret\(accountId, secretPayload\)/g),
    ].map((m) => nameAt(m.index!)),
  };
}

test('all original and removal-record write sites stay classified', () => {
  const secure = sites('AccountSecureStorage.ts');
  const pending = sites('pinSetupPending.ts');
  const raw = [...secure.raw, ...pending.raw];
  const bounded = [...secure.bounded, ...pending.bounded];
  expect(raw.length - 3 + bounded.length + secure.delegated.length).toBe(71);
  expect(bounded.length).toBe(43);
  expect(secure.delegated).toEqual(['migrateLegacyAccountDataLocked']);
  expect(bounded.every((method) => IN_SCOPE.has(method))).toBe(true);
  const actual = raw.reduce<Record<string, number>>((counts, method) => {
    counts[method] = (counts[method] ?? 0) + 1;
    return counts;
  }, {});
  expect(actual).toEqual(OUT_OF_SCOPE_CLASSIFIED);
});
