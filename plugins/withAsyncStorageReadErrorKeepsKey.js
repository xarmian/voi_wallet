const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

// Keep an AsyncStorage key when its file exists but cannot be read (iOS).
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
// This edits node_modules, so it must fail loudly rather than do nothing:
//  - it throws unless AsyncStorage is exactly the version this was written for
//    (re-read RNCAsyncStorage.mm on a bump; drop this plugin if upstream fixed it);
//  - it throws unless the anchor snippet is found exactly once.
// It is idempotent (a marker) so repeated prebuilds don't stack edits.
//
// It takes effect only where the RNCAsyncStorage pod is compiled from source:
// Expo can link a precompiled framework instead, which would ignore the patch.
// expo.autolinking.ios.buildFromSource in package.json keeps this pod on source.
// Remove that entry together with this plugin.

const EXPECTED_VERSION = '2.2.0';
const MARKER =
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
const READ_REPLACEMENT = `            // ${MARKER}: the next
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

function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function patchSource(source) {
  if (source.includes(MARKER)) {
    // The marker is only the edit's first line, so it does not prove the rest.
    // Accept the file as already patched only if the whole edit is present byte
    // for byte. This is not an integrity check of the whole file: damage
    // elsewhere is left to the Objective-C compile. A file with the marker but
    // not the whole edit (an interrupted write, or output of an older version
    // of this plugin) stops the build here.
    if (!source.includes(READ_REPLACEMENT)) {
      throw new Error(
        'withAsyncStorageReadErrorKeepsKey: RNCAsyncStorage.mm carries the marker but not the whole current edit (partial or older patch). Run `npm ci` (it removes node_modules and reinstalls AsyncStorage unpatched) and rebuild.'
      );
    }
    return source;
  }
  const n = countOf(source, READ_ANCHOR);
  if (n !== 1) {
    throw new Error(
      `withAsyncStorageReadErrorKeepsKey: expected the read anchor once in RNCAsyncStorage.mm, found ${n}. AsyncStorage changed; re-read it.`
    );
  }
  return source.replace(READ_ANCHOR, () => READ_REPLACEMENT);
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
module.exports.READ_ANCHOR = READ_ANCHOR;
module.exports.READ_REPLACEMENT = READ_REPLACEMENT;
