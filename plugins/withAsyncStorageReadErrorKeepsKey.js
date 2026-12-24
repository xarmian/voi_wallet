const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

// Keep an AsyncStorage key when its file exists but cannot be read, and never
// let a write that failed look saved (iOS).
//
// AsyncStorage on iOS keeps a value over 1024 characters in its own file;
// manifest.json only names the key. _getValueForKey in RNCAsyncStorage.mm
// removes the key from the in-memory manifest whenever RCTReadFile returns nil,
// and RCTReadFile returns nil both when the file does not exist and when it
// exists but could not be read. After one failed read, later reads return null
// with no error, and the next write that changes the manifest saves it without
// the key. The value is then lost to the app for good, although its file is
// intact. AsyncStorage 3.1.1 has the same lines, so a version bump is no fix.
//
// The fix: read into a local error, pass it on to the caller, and remove the key
// only when there was no error (the file does not exist). A failed read is then
// reported every time, and a later read can still succeed.
//
// The other edits are for writes. Chat history removes one copy of a message
// once another one reads back, so what reads back must be on disk:
//  - _writeEntry put a long value in the cache before it looked at the file
//    error. A failed write then read back as the new value until the app was
//    restarted. The value is now cached only when its file was written.
//  - _writeManifest left the manifest in memory ahead of the one on disk when it
//    failed. The next write of a new key then saw nothing to change, skipped the
//    manifest and reported success, and the key was gone after a restart. The
//    next call now reads the manifest from disk again.
//  - _writeEntry deleted the file of a value that became short before the
//    manifest that holds the short value was saved. A crash in between lost
//    both. multiSet and multiMerge now delete the file after that.
//  - multiRemove deleted a file only if the manifest pointed to it. A crash just
//    before the later deletion above leaves a file that it doesn't point to, and
//    Delete Everything would miss it. It now deletes the file of every key.
//
// This edits node_modules, so it must fail loudly rather than do nothing:
//  - it throws unless AsyncStorage is exactly the version this was written for
//    (re-read RNCAsyncStorage.mm on a bump; drop this plugin if upstream fixed it);
//  - it throws unless every anchor snippet is found exactly once, and on a file
//    that has only some of the edits.
// It is idempotent (the markers) so repeated prebuilds don't stack edits.
//
// It takes effect only where the RNCAsyncStorage pod is compiled from source:
// Expo can link a precompiled framework instead, which would ignore the patch.
// expo.autolinking.ios.buildFromSource in package.json keeps this pod on source.
// Remove that entry together with this plugin.

const EXPECTED_VERSION = '2.2.0';

const READ_MARKER =
  'a read error means the file is there but unreadable, so keep the key';
const READ_ANCHOR = `            value = RCTReadFile(filePath, key, errorOut);
            if (value) {
                [RCTGetCache() setObject:value forKey:key cost:value.length];
            } else {
                // file does not exist after all, so remove from manifest (no need to save
                // manifest immediately though, as cost of checking again next time is negligible)
                [_manifest removeObjectForKey:key];
            }
`;
const READ_REPLACEMENT = `            // ${READ_MARKER}: the next
            // manifest save would otherwise drop it for good
            NSDictionary *readError = nil;
            value = RCTReadFile(filePath, key, &readError);
            if (readError && errorOut) {
                *errorOut = readError;
            }
            if (value) {
                [RCTGetCache() setObject:value forKey:key cost:value.length];
            } else if (!readError) {
                // file does not exist after all, so remove from manifest (no need to save
                // manifest immediately though, as cost of checking again next time is negligible)
                [_manifest removeObjectForKey:key];
            }
`;

const CACHE_MARKER = 'a value that is not in its file must not read back';
const CACHE_ANCHOR = `    [value writeToFile:filePath atomically:YES encoding:NSUTF8StringEncoding error:&error];
    [RCTGetCache() setObject:value forKey:key cost:value.length];
`;
const CACHE_REPLACEMENT = `    [value writeToFile:filePath atomically:YES encoding:NSUTF8StringEncoding error:&error];
    // ${CACHE_MARKER}: the old
    // file is still whole after a failed write, so the next read gives the old value
    if (error) {
        [RCTGetCache() removeObjectForKey:key];
    } else {
        [RCTGetCache() setObject:value forKey:key cost:value.length];
    }
`;

const MANIFEST_MARKER = 'memory must not claim more than the disk holds';
const MANIFEST_ANCHOR = `        errorOut = RCTMakeError(@"Failed to write manifest file.", error, nil);
        RCTAppendError(errorOut, errors);
`;
const MANIFEST_REPLACEMENT = `        errorOut = RCTMakeError(@"Failed to write manifest file.", error, nil);
        RCTAppendError(errorOut, errors);
        // ${MANIFEST_MARKER}: the next call
        // reads the manifest again, or a second write of a new key would find it there and skip
        // the manifest
        _haveSetup = NO;
`;

const SHORT_VALUE_MARKER =
  'the old file is the only saved copy until the manifest is saved';
const SHORT_VALUE_ANCHOR = `            // If the value already existed but wasn't inlined, remove the old file.
            [[NSFileManager defaultManager] removeItemAtPath:filePath error:nil];
            [RCTGetCache() removeObjectForKey:key];
`;
const SHORT_VALUE_REPLACEMENT = `            // ${SHORT_VALUE_MARKER},
            // so the caller removes it after that
            [RCTGetCache() removeObjectForKey:key];
`;

const OLD_FILES_MARKER =
  'call this only once the manifest that holds the short values is saved';
const OLD_FILES_ANCHOR = `- (NSDictionary *)_appendItemForKey:(NSString *)key
`;
const OLD_FILES_REPLACEMENT = `// Deletes the files of values that became short:
// ${OLD_FILES_MARKER}
- (void)_removeFilesOfShortValues:(NSArray<NSArray<NSString *> *> *)kvPairs
{
    for (NSArray<NSString *> *entry in kvPairs) {
        if (entry.count == 2 && [_manifest[entry[0]] isKindOfClass:[NSString class]]) {
            [[NSFileManager defaultManager] removeItemAtPath:[self _filePathForKey:entry[0]]
                                                       error:nil];
        }
    }
}

${OLD_FILES_ANCHOR}`;

// multiSet and multiMerge end the same way, so each anchor starts at the call
// that tells them apart.
const SET_MARKER =
  'multiSet: a manifest that was not saved still needs the old files';
const SET_ANCHOR = `        NSDictionary *keyError = [self _writeEntry:entry changedManifest:&changedManifest];
        RCTAppendError(keyError, &errors);
    }
    if (changedManifest) {
        [self _writeManifest:&errors];
    }
`;
const SET_REPLACEMENT = `        NSDictionary *keyError = [self _writeEntry:entry changedManifest:&changedManifest];
        RCTAppendError(keyError, &errors);
    }
    // ${SET_MARKER}
    if (changedManifest && ![self _writeManifest:&errors]) {
        [self _removeFilesOfShortValues:kvPairs];
    }
`;
const MERGE_MARKER =
  'multiMerge: a manifest that was not saved still needs the old files';
const MERGE_ANCHOR = `                keyError = [self _writeEntry:entry changedManifest:&changedManifest];
            }
        }
        RCTAppendError(keyError, &errors);
    }
    if (changedManifest) {
        [self _writeManifest:&errors];
    }
`;
const MERGE_REPLACEMENT = `                keyError = [self _writeEntry:entry changedManifest:&changedManifest];
            }
        }
        RCTAppendError(keyError, &errors);
    }
    // ${MERGE_MARKER}
    if (changedManifest && ![self _writeManifest:&errors]) {
        [self _removeFilesOfShortValues:kvPairs];
    }
`;

const REMOVE_MARKER =
  'a crash can leave a file that the manifest does not point to';
const REMOVE_ANCHOR = `            if (_manifest[key] == (id)kCFNull) {
                NSString *filePath = [self _filePathForKey:key];
                [[NSFileManager defaultManager] removeItemAtPath:filePath error:nil];
                [RCTGetCache() removeObjectForKey:key];
            }
            if (_manifest[key]) {
`;
const REMOVE_REPLACEMENT = `            // ${REMOVE_MARKER},
            // and a removal must not leave a value behind
            NSString *filePath = [self _filePathForKey:key];
            [[NSFileManager defaultManager] removeItemAtPath:filePath error:nil];
            [RCTGetCache() removeObjectForKey:key];
            if (_manifest[key]) {
`;

const EDITS = [
  ['read', READ_MARKER, READ_ANCHOR, READ_REPLACEMENT],
  ['cache', CACHE_MARKER, CACHE_ANCHOR, CACHE_REPLACEMENT],
  ['manifest', MANIFEST_MARKER, MANIFEST_ANCHOR, MANIFEST_REPLACEMENT],
  [
    'short value',
    SHORT_VALUE_MARKER,
    SHORT_VALUE_ANCHOR,
    SHORT_VALUE_REPLACEMENT,
  ],
  ['old files', OLD_FILES_MARKER, OLD_FILES_ANCHOR, OLD_FILES_REPLACEMENT],
  ['multiSet', SET_MARKER, SET_ANCHOR, SET_REPLACEMENT],
  ['multiMerge', MERGE_MARKER, MERGE_ANCHOR, MERGE_REPLACEMENT],
  ['multiRemove', REMOVE_MARKER, REMOVE_ANCHOR, REMOVE_REPLACEMENT],
].map(([name, marker, anchor, replacement]) => ({
  name,
  marker,
  anchor,
  replacement,
}));

function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function patchSource(source) {
  if (EDITS.some(({ marker }) => source.includes(marker))) {
    // A marker is only one line of an edit, so it does not prove the rest.
    // Accept the file as already patched only if every edit is present byte for
    // byte. This is not an integrity check of the whole file: damage elsewhere
    // is left to the Objective-C compile. A file with only some of the edits
    // (an interrupted write, or output of an older version of this plugin)
    // stops the build here.
    if (EDITS.some(({ replacement }) => countOf(source, replacement) !== 1)) {
      throw new Error(
        'withAsyncStorageReadErrorKeepsKey: RNCAsyncStorage.mm carries a marker but not the whole current edit (partial or older patch). Run `npm ci` (it removes node_modules and reinstalls AsyncStorage unpatched) and rebuild.'
      );
    }
    return source;
  }
  for (const { name, anchor } of EDITS) {
    const n = countOf(source, anchor);
    if (n !== 1) {
      throw new Error(
        `withAsyncStorageReadErrorKeepsKey: expected the ${name} anchor once in RNCAsyncStorage.mm, found ${n}. AsyncStorage changed; re-read it.`
      );
    }
  }
  return EDITS.reduce(
    (patched, { anchor, replacement }) =>
      patched.replace(anchor, () => replacement),
    source
  );
}

function patchAsyncStorage(packageDir) {
  const { version } = JSON.parse(
    fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')
  );
  if (version !== EXPECTED_VERSION) {
    throw new Error(
      `withAsyncStorageReadErrorKeepsKey: written for AsyncStorage ${EXPECTED_VERSION}, found ${version}. Re-check RNCAsyncStorage.mm and update or remove this plugin.`
    );
  }
  const file = path.join(packageDir, 'ios/RNCAsyncStorage.mm');
  const before = fs.readFileSync(file, 'utf8');
  const after = patchSource(before);
  if (after !== before) {
    // Write beside the target and rename, so an interrupted write should not
    // leave a half-patched RNCAsyncStorage.mm behind (a rename within one
    // directory is atomic on the filesystems we build on).
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, after);
    fs.renameSync(tmp, file);
  }
  return after;
}

const withAsyncStorageReadErrorKeepsKey = (config) =>
  withDangerousMod(config, [
    'ios',
    (config) => {
      const packageDir = path.dirname(
        require.resolve(
          '@react-native-async-storage/async-storage/package.json',
          { paths: [config.modRequest.projectRoot] }
        )
      );
      patchAsyncStorage(packageDir);
      return config;
    },
  ]);

module.exports = withAsyncStorageReadErrorKeepsKey;
module.exports.patchSource = patchSource;
module.exports.patchAsyncStorage = patchAsyncStorage;
module.exports.EXPECTED_VERSION = EXPECTED_VERSION;
module.exports.EDITS = EDITS;
