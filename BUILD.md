# Set correct version of node
nvm use node

# Android SDK Paths
export ANDROID_HOME=$HOME/Library/Android/sdk
export PATH=$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH

# Expo Doctor
npx expo-doctor

# `eas build` computes the project fingerprint on this machine before the
# build starts, which loads metro.config.js. Its guard needs
# EXPO_PUBLIC_USE_RN_FETCH=1 in the shell: that step reads neither .env nor the
# eas.json profile env (which applies only inside the build). The npm
# build:android:* scripts set it themselves.

## Required environment for release builds

EAS builds with the `preview` or `production` profile stop during config evaluation if any of these variables is missing or blank.

- `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID` (or `WALLETCONNECT_PROJECT_ID`)
- `EXPO_PUBLIC_SUPABASE_URL`
- `EXPO_PUBLIC_SUPABASE_ANON_KEY`
- `EXPO_PUBLIC_DEFLEX_API_KEY`

Set them in the EAS project environment variables for the matching environment or export them in the shell for `--local` builds.
The build archive excludes the gitignored `.env` file.

EAS sets no build profile for `eas update`, so this check skips updates. Publish updates only from a checkout with a complete `.env`.

# Build preview release for Android on Expo Cloud
EXPO_PUBLIC_USE_RN_FETCH=1 eas build --platform android --profile preview

# Build preview release for Android locally
npm run build:android:preview

# NOTE: the Android `preview` profile is a RELEASE build (:app:assembleRelease),
# so it is the artifact that exercises R8 minification + resource shrinking
# (enabled in app.config.js, TASK-209). A debug or dev-client build does NOT --
# both flags apply only under the `release` buildType. Any verification of
# minification, keep rules, or APK size must use preview or production.

# Regenerate the Android project from scratch (REQUIRED after changing config
# plugins -- expo-build-properties only purges its own tagged proguard block, so
# an incremental prebuild can leave stale rules behind from a removed plugin)
npx expo prebuild --clean -p android

# Prebuild for iOS
npx expo prebuild --platform ios

# Build production (TestFlight, store) release for iOS (locally)
EXPO_PUBLIC_USE_RN_FETCH=1 eas build --platform ios --profile production --local

# Submit/upload production iOS release to App Store Connect
eas submit --platform ios --profile production

# Manage EAS Keys/credentials
eas credentials -p ios

# Push update to preview channel
eas update --channel preview --message "Test update"

