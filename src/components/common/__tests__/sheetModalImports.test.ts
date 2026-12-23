import { readdirSync, readFileSync } from 'fs';
import { join, sep } from 'path';
import ts from 'typescript';

const LIBRARY = '@gorhom/bottom-sheet';

/** Whether the source imports the library's own sheet as a value. */
function importsSheet(source: string): boolean {
  return ts
    .createSourceFile('file.tsx', source, ts.ScriptTarget.Latest)
    .statements.some((statement) => {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== LIBRARY
      )
        return false;
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) return false;
      // The default export is BottomSheet, whatever it is called here.
      if (clause.name) return true;
      const bindings = clause.namedBindings;
      if (!bindings) return false;
      if (ts.isNamespaceImport(bindings)) return true;
      return bindings.elements.some(
        (element) =>
          !element.isTypeOnly &&
          ['BottomSheetModal', 'BottomSheet', 'default'].includes(
            (element.propertyName ?? element.name).text
          )
      );
    });
}

it.each([
  "import { BottomSheetModal } from '@gorhom/bottom-sheet';",
  'import { BottomSheetModal } from "@gorhom/bottom-sheet";',
  "import {\n  BottomSheetBackdrop,\n  BottomSheetModal,\n} from '@gorhom/bottom-sheet';",
  "import { BottomSheetModal as Sheet } from '@gorhom/bottom-sheet';",
  "import { BottomSheet } from '@gorhom/bottom-sheet';",
  "import BottomSheet from '@gorhom/bottom-sheet';",
  "import Sheet, { BottomSheetView } from '@gorhom/bottom-sheet';",
  "import { default as Sheet } from '@gorhom/bottom-sheet';",
  "import * as Sheets from '@gorhom/bottom-sheet';",
])('catches %j', (source) => {
  expect(importsSheet(source)).toBe(true);
});

it.each([
  "import type { BottomSheetModal } from '@gorhom/bottom-sheet';",
  "import type BottomSheet from '@gorhom/bottom-sheet';",
  "import { type BottomSheetModal, BottomSheetView } from '@gorhom/bottom-sheet';",
  "import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';",
  "import { BottomSheetView, BottomSheetFlatList, BottomSheetBackdrop } from '@gorhom/bottom-sheet';",
  "import { BottomSheetModal } from './mine';",
  "// import { BottomSheetModal } from '@gorhom/bottom-sheet';",
])('allows %j', (source) => {
  expect(importsSheet(source)).toBe(false);
});

it('limits the library sheet to SheetModal', () => {
  const src = join(__dirname, '../../..');
  const sheetModal = join('components', 'common', 'SheetModal.tsx');
  const users = readdirSync(src, {
    recursive: true,
    encoding: 'utf8',
  }).filter((file) => {
    if (
      !/\.[jt]sx?$/.test(file) ||
      file.split(sep).includes('__tests__') ||
      /\.test\.[jt]sx?$/.test(file)
    )
      return false;
    const source = readFileSync(join(src, file), 'utf8');
    return source.includes(LIBRARY) && importsSheet(source);
  });
  expect(users).toEqual([sheetModal]);
});
