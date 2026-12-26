const { assertReleaseBuildEnv } = require('./buildEnvGuard');
assertReleaseBuildEnv();

const IS_DEV = process.env.APP_VARIANT === 'development';
const WALLETCONNECT_PROJECT_ID =
  process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID ||
  process.env.WALLETCONNECT_PROJECT_ID ||
  '';
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';

const withImageColorsJvmTarget = require('./plugins/withImageColorsJvmTarget');
const withExpoUpdatesEmbeddedAssetWins = require('./plugins/withExpoUpdatesEmbeddedAssetWins');
const withAsyncStorageReadErrorKeepsKey = require('./plugins/withAsyncStorageReadErrorKeepsKey');
const withAsyncStorageSize = require('./plugins/withAsyncStorageSize');
const withAndroidEarlyLink = require('./plugins/withAndroidEarlyLink');
const withIosWindowReconnect = require('./plugins/withIosWindowReconnect');

// One source of truth for the marketing version (PLAN-375): package.json.
// runtimeVersion uses the appVersion policy, so changing package.json's
// version also moves the OTA runtime channel.
const { version: APP_VERSION } = require('./package.json');

const APP_ICON = './assets/app-icon.png';
const SPLASH = {
  image: './assets/splash-light.png',
  resizeMode: 'contain',
  backgroundColor: '#B6D6FF',
  dark: {
    image: './assets/splash-dark.png',
    backgroundColor: '#091634',
  },
};

// R8 keep rules for Android release builds (TASK-209 / PLAN-267).
//
// These live here rather than in a custom config plugin because
// expo-build-properties purges and rewrites its own tagged block on every
// prebuild, whereas a plugin that appends behind a string-marker check goes
// stale silently once the rules are edited.
//
// WHY EACH BLOCK EXISTS — do not trim without reading PLAN-267 DR-2. React
// Native ships exactly ONE consumer proguard file
// (ReactAndroid/proguard-rules.pro, wired at ReactAndroid/build.gradle.kts:579
// in RN 0.88). Two further rule files exist in the RN tree — reactnative.pro
// and fbjni.pro — but are referenced by NO gradle script, so their rules are
// absent from the build and this app must supply them itself.
//
// Re-audited for Expo SDK 58 / RN 0.88 (FR-374 / PLAN-375 DR-9): every rule
// below still protects a class present in that tree and none is covered by a
// shipped consumer file, so all are kept; only the source references changed.
const ANDROID_PROGUARD_RULES = `
# --- Expo Modules ---
# Carried over verbatim from the deleted plugins/withExpoModulesProguard.js so
# that removal is provably lossless. The two kotlin lines are redundant under
# expo.modules.** (proguard's "class" matches interfaces too); kept for parity.
-keep class expo.modules.** { *; }
-keep class expo.modules.kotlin.** { *; }
-keep interface expo.modules.kotlin.** { *; }

# --- Expo io.github.expo.* JNI layer (new in SDK 58) ---
# expo-modules-core 58 adds a C++ layer whose Java side lives under
# io.github.expo.* (kolibri runtime 0.2.0 + io.github.expo.modules.v2.{jsi,
# args,events,errors,records,sharedobjects,types}). libexpo-kolibri.so and
# libexpo-modules-core.so resolve these classes and members BY NAME, and
# neither expo-modules-core's proguard-rules.pro nor the kolibri artifacts
# ship keep rules for them. Without this rule R8 renames/removes them and the
# release app aborts at startup (NoSuchFieldError NativeObject.nativePointer,
# then ClassNotFoundException io.github.expo.modules.v2.jsi.AttachedRuntime).
# Found by FR-374 T2's assembleRelease, 2026-10-12 (PLAN-375 DR-9 amendment).
-keep class io.github.expo.** { *; }
-keep interface io.github.expo.** { *; }

# --- WalletConnect react-native-compat 2.25: yttrium-wcpay (Rust via JNA/uniffi) ---
# @walletconnect/react-native-compat >=2.25 links Reown's yttrium-wcpay
# (android/build.gradle:115-120): libuniffi_yttrium_wcpay.so bound through
# JNA. JNA resolves Structure/Callback/Library classes and fields reflectively,
# and the uniffi bindings (package uniffi.*) are looked up by name, and NEITHER
# artifact ships keep rules. java.awt is referenced only from JNA's desktop
# code path (Native.getWindowHandle0) and never loads on Android.
# Found by FR-374 T6's assembleRelease, 2026-10-17 (PLAN-375 DR-9 amendment).
-dontwarn java.awt.**
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class uniffi.** { *; }

# --- fbjni hybrid pattern ---
# Mirrors the unreferenced react-native/.../hermes/reactexecutor/fbjni.pro.
# HybridData is resolved by FIELD NAME from C++; renaming it breaks JNI init.
# react-native-nitro-modules carries unannotated mHybridData fields
# (ArrayBuffer.kt:29, AnyValue.kt:25, NitroModules.kt:20).
-keepclassmembers class * {
    com.facebook.jni.HybridData *;
    <init>(com.facebook.jni.HybridData);
}
-keepclasseswithmembers class * {
    com.facebook.jni.HybridData *;
}

# --- RN annotation-processor generated classes ---
# Mirrors the unreferenced react-native/.../react/bridge/reactnative.pro:15-18.
# ViewManagerPropertyUpdater.kt:134 does Class.forName("<cls>$$PropsSetter") —
# @react-native-community/slider is a SimpleViewManager, NOT a NativeModule, so
# proguard-rules.pro:44 does not cover it. react-native-gesture-handler
# (RNGestureHandlerPackage.kt:64) and @react-native-async-storage
# (AsyncStoragePackage.java:48) do Class.forName("<cls>$$ReactModuleInfoProvider")
# and fall back to reading @ReactModule reflectively — so a stripped annotation
# is a STARTUP CRASH, not a degradation. "{ *; }" is stronger than RN's bare
# -keep because both sites call newInstance(), needing the default constructor.
-keepnames class * extends com.facebook.react.uimanager.ViewManager
-keepnames class * extends com.facebook.react.uimanager.ReactShadowNode
-keep class **$$PropsSetter { *; }
-keep class **$$ReactModuleInfoProvider { *; }
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keep @interface com.facebook.react.module.annotations.ReactModule

# --- Nitro (react-native-quick-crypto) ---
# C++ resolves these by literal JNI descriptor (JAnyMap.hpp:23, JPromise.hpp:20,
# JHybridObject.hpp:24). No shipped consumer rule covers them. If stripped, the
# KAT parity gates in src/services/secure/scryptKdf.ts and pbkdf2Kdf.ts fall back
# to @noble and CryptoJS — correct but far slower — and each console.warns.
-keep class com.margelo.nitro.** { *; }

# --- Expo Module outside the expo.modules.* namespace ---
# react-native-image-colors is an Expo Module() in its own package, so the
# expo.modules.** rule above does not reach it.
-keep class com.reactnativeimagecolors.** { *; }

# --- react-native-screens (TASK-312) ---
# Back-navigation flashed a frame of the screen just departed. Bisected on
# device: Test A (minify OFF + shrinkResources OFF) removed the flash, proving
# R8 rather than release-build semantics; Test B (minify ON + shrinkResources
# OFF) reproduced it, isolating CODE shrinking as the cause and exonerating
# resource shrinking.
#
# react-native-screens' own consumer rule (android/consumer-rules.pro, wired via
# consumerProguardFiles) is only -keepnames on its Fragment subclasses: it keeps
# those class NAMES but still ALLOWS shrinking, and reaches nothing else. So the
# native stack/fragment machinery that drives the pop transition is otherwise
# subject to shrinking. RN's own rules do not reach it either: proguard-rules.pro
# covers NativeModules, and the ViewManager rule above is also -keepnames.
-keep class com.swmansion.rnscreens.** { *; }

# --- Enum values()/valueOf() ---
# The standard rule, absent from RN's shipped file. Kotlin/Java enums whose
# constants are resolved from a string via valueOf() break silently when R8
# strips the synthetic accessors. No direct Enum.valueOf was found in
# com.swmansion.rnscreens (its stack/presentation/animation enums are matched
# structurally), so this is defence-in-depth for transitive dependencies rather
# than a proven fix — it is cheap, and its absence is a real gap either way.
-keepclassmembers enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}
`;

export default {
  "expo": {
    "name": IS_DEV ? "Voi Wallet (Dev)" : "Voi Wallet",
    "slug": "voi-wallet",
    "version": APP_VERSION,
    "orientation": "portrait",
    "icon": APP_ICON,
    "userInterfaceStyle": "automatic",
    "experiments": {
      "reactCompiler": true
    },
    "scheme": "voi",
    "platforms": ["ios", "android"],
    "updates": {
      "enabled": true,
      "fallbackToCacheTimeout": 0,
      "checkAutomatically": "ON_ERROR_RECOVERY",
      "url": "https://u.expo.dev/48f3eead-a427-4651-9b06-6b952fc8b84d"
    },
    "runtimeVersion": {
      "policy": "appVersion"
    },
    "splash": SPLASH,
    "assetBundlePatterns": [
      "**/*"
    ],
    "ios": {
      "supportsTablet": true,
      "jsEngine": "hermes",
      "bundleIdentifier": IS_DEV ? "com.voinetwork.wallet.dev" : "com.voinetwork.wallet",
      "buildNumber": "35",
      "icon": APP_ICON,
      "splash": SPLASH,
      "associatedDomains": ["applinks:www.getvoi.app"],
      "infoPlist": {
        "CFBundleURLTypes": [
          {
            "CFBundleURLName": "WalletConnect",
            "CFBundleURLSchemes": ["wc", "voi"]
          }
        ],
        "ITSAppUsesNonExemptEncryption": false,
        "NSCameraUsageDescription": "This app uses the camera to scan QR codes for wallet connections and transactions.",
        "NSFaceIDUsageDescription": "This app uses Face ID for secure wallet authentication.",
        "NSBluetoothAlwaysUsageDescription": "This app uses Bluetooth to connect to Ledger devices.",
        "UIBackgroundModes": ["remote-notification"]
      }
    },
    "android": {
      "adaptiveIcon": {
        "foregroundImage": "./assets/adaptive-icon-foreground.png",
        "backgroundImage": "./assets/adaptive-icon-background.png",
        "backgroundColor": "#B6D6FF"
      },
      "jsEngine": "hermes",
      "predictiveBackGestureEnabled": false,
      "package": IS_DEV ? "com.voinetwork.wallet.dev" : "com.voinetwork.wallet",
      "googleServicesFile": IS_DEV ? "./google-services-dev.json" : "./google-services.json",
      "versionCode": 35,
      "permissions": [
        "CAMERA",
        "USE_BIOMETRIC",
        "USE_FINGERPRINT"
      ],
      // Removed from the merged manifest. Play requires a declaration for the
      // photo/video permissions; the app picks files via the system document
      // picker / Storage Access Framework and only uses FLAG_SECURE screen
      // protection, so it needs no media or storage access. RECORD_AUDIO comes
      // from the auto-applied expo-camera plugin (QR scanning only) and
      // SYSTEM_ALERT_WINDOW from Expo's default manifest template.
      "blockedPermissions": [
        "android.permission.READ_MEDIA_IMAGES",
        "android.permission.READ_MEDIA_VIDEO",
        "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.RECORD_AUDIO",
        "android.permission.SYSTEM_ALERT_WINDOW"
      ],
      "intentFilters": [
        {
          "action": "VIEW",
          "category": ["DEFAULT", "BROWSABLE"],
          "data": [
            { "scheme": "wc" },
            { "scheme": "voi" }
          ]
        },
        {
          "action": "VIEW",
          "autoVerify": true,
          "category": ["DEFAULT", "BROWSABLE"],
          "data": [
            {
              "scheme": "https",
              "host": "www.getvoi.app",
              "pathPrefix": "/wc"
            }
          ]
        }
      ]
    },
    "web": {
      "favicon": "./assets/voi_wallet_logo.png"
    },
    "extra": {
      "walletConnectProjectId": WALLETCONNECT_PROJECT_ID || undefined,
      "supabaseUrl": SUPABASE_URL || undefined,
      "supabaseAnonKey": SUPABASE_ANON_KEY || undefined,
      "eas": {
        "projectId": "48f3eead-a427-4651-9b06-6b952fc8b84d"
      }
    },
    "plugins": [
      [
        "expo-build-properties",
        {
          android: {
            // SDK levels, buildTools and Kotlin are deliberately NOT pinned
            // (FR-374 / PLAN-375 DR-5): they follow the React Native 0.88
            // defaults (react-native/gradle/libs.versions.toml: compileSdk 37,
            // targetSdk 36, minSdk 24, buildTools 37.0.0, Kotlin 2.2.0,
            // AGP 9.2.1). compileSdk 37 is the AAR-metadata floor of the
            // SDK 58 Expo modules and targetSdk 36 is the Play requirement;
            // re-pinning lower breaks one or the other.
            // R8 code shrinking + resource shrinking, release builds only
            // (TASK-209 / PLAN-267). Debug and dev-client builds are
            // unaffected: android/app/build.gradle applies both under the
            // `release` buildType only.
            //
            // These MUST go through expo-build-properties, not
            // android/gradle.properties — /android is gitignored and untracked,
            // so EAS regenerates it from the prebuild template and would never
            // see a local edit.
            //
            // Resource shrinking needs no hand-written keep.xml: the Expo
            // bundler writes an exhaustive one. build.gradle sets
            // bundleCommand = "export:embed", BundleHermesCTask passes
            // --assets-dest <build/generated/res/react/VARIANT>, and @expo/cli
            // persistMetroAssets.js createKeepFileAsync emits <res>/raw/keep.xml
            // listing every Metro asset by its generated identifier.
            // Both restored to `true` after the TASK-312 bisect. Test A (both
            // OFF) removed the back-nav flash, proving R8 rather than
            // release-build semantics; Test B (minify ON, shrinkResources OFF)
            // reproduced it, isolating CODE shrinking and exonerating resource
            // shrinking. The fix is therefore a keep rule, not a flag — see the
            // react-native-screens block in ANDROID_PROGUARD_RULES above — so
            // both wins from TASK-209 are kept rather than traded away.
            enableMinifyInReleaseBuilds: true,
            enableShrinkResourcesInReleaseBuilds: true,
            extraProguardRules: ANDROID_PROGUARD_RULES,
          },
        },
      ],
      [
        "expo-splash-screen",
        { ...SPLASH, imageWidth: 288 }
      ],
      [
        "expo-notifications",
        {
          "icon": "./assets/voi_wallet_logo_crop.png",
          "color": "#8B5CF6"
        }
      ],
      "expo-secure-store",
      // Explicit so the auto-applied default doesn't request the microphone.
      [
        "expo-camera",
        {
          "recordAudioAndroid": false,
          "microphonePermission": false,
          "cameraPermission": "This app uses the camera to scan QR codes for wallet connections and transactions."
        }
      ],
      // Native scrypt KDF (HT-138 fix). react-native-quick-crypto ships an Expo
      // config plugin; it autolinks via Nitro. If `expo prebuild` errors on this
      // line, remove it — the Nitro module still autolinks without the plugin.
      "react-native-quick-crypto",
      withImageColorsJvmTarget,
      // TASK-503: an embedded resource path (android_res or android_asset) wins
      // over a stale expo-updates DB row for the same key (blank icons after an
      // in-place update from a build whose node_modules layout differed).
      // Throws if expo-updates changes.
      withExpoUpdatesEmbeddedAssetWins,
      // iOS: an AsyncStorage key stays in the manifest when its file exists but
      // cannot be read (one failed read otherwise loses the stored value for
      // good), and a write that failed never looks saved. Throws if
      // AsyncStorage changes.
      withAsyncStorageReadErrorKeepsKey,
      // Android: 20 MB instead of 6 for everything in AsyncStorage. Past the
      // limit every write in the app fails.
      withAsyncStorageSize,
      // Android: a link that arrives before the app has loaded still opens, and
      // an old link does not open again when Android recreates the activity.
      // Throws if MainActivity changes.
      withAndroidEarlyLink,
      // iOS: when iOS drops the window of the app in the background and connects
      // a new one, the running app moves to it instead of starting a second time
      // under a new splash screen. Throws if SceneDelegate changes.
      withIosWindowReconnect,
    ]
  }
};
