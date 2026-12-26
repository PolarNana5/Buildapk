# Building the Android APK

## The preview is not the app

The web preview runs the same TypeScript through `react-native-web`, which maps
React Native components onto DOM and CSS. The logic is identical — same project
model, same DSP, same store — but these things are genuinely different:

| | Web preview | Android APK |
|---|---|---|
| Rendering | DOM + CSS | Native views (Yoga layout) |
| Audio output | Web Audio API | Native audio module |
| Storage | `localStorage`, ~5 MB | SQLite, effectively unlimited |
| File export | Limited | Full `expo-file-system` |
| Share sheet | Not available | Native Android intent |
| JS engine | V8 / JavaScriptCore | Hermes |
| Keyboard | Browser's | Native, covers the screen |
| Layout quirks | Font metrics, shadows, rounding | Pixel-accurate to the design |

Two consequences worth knowing before you judge the app from the preview:

- **Audio timing.** The DSP is pure JavaScript and generates the same samples in
  both, but the web has to hand them to `AudioContext` on the browser's
  schedule. Dropouts that appear in the preview usually do not appear on device,
  and the reverse is also possible.
- **Layout.** Anything positioned near the bottom of the screen will sit
  differently once the Android navigation bar and the soft keyboard exist.

So: use the preview to check that features work and the sound is right. Use the
APK to judge how it feels.

## Route 1 — GitHub Actions (no Expo account)

`.github/workflows/build-android.yml` builds the APK on a GitHub runner. It
needs nothing but the repository.

**Trigger it**

```bash
git tag v0.1.0
git push --tags
```

That creates a GitHub Release with the APK attached. Or run it manually from
**Actions → Build Android APK → Run workflow**, which uploads the APK as a
downloadable artifact instead.

The workflow first runs `npm run typecheck` and `npm run test:all`, and only
builds if both pass. A broken commit cannot produce an APK.

**What it does**

1. `npm ci` from the lockfile
2. `npx expo prebuild --platform android --no-install` — generates `android/`
3. `tools/patch-android-signing.mjs` — points the release build at your key
4. `./gradlew assembleRelease`
5. Uploads `kidz-studio-<version>.apk`

**Signing**

With no secrets configured, the APK is signed with the debug key. It installs
fine on any phone, but every build shares a key that is public knowledge, so it
cannot be distributed and cannot be updated in place.

To sign properly, once:

```bash
node tools/generate-keystore.mjs
```

That writes `android-release.keystore` (gitignored) and prints four values. Add
them under **Settings → Secrets and variables → Actions**:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the long base64 blob |
| `ANDROID_STORE_PASSWORD` | the password printed |
| `ANDROID_KEY_ALIAS` | `kidzstudio` |
| `ANDROID_KEY_PASSWORD` | the same password |

Re-run the workflow. **Back up `android-release.keystore`** — without it you can
never ship an update over an existing install, and the app would have to be
reinstalled from scratch.

**Build options**

The manual trigger has two inputs:

- `abi`: `universal` (all four architectures, larger APK) or `arm64-v8a` (the
  only one modern phones need, roughly a quarter the size)
- `profile`: currently only `release`

## Route 2 — EAS Build (needs an Expo account)

`apps/mobile/eas.json` is configured for EAS. This builds on Expo's
infrastructure and handles credentials for you.

```bash
npm install -g eas-cli
cd apps/mobile
eas login
eas build --platform android --profile preview
```

`preview` produces an APK; `production` produces an AAB for the Play Store.
EAS will offer to generate and store the keystore, which removes the manual
secret setup — at the cost of depending on their service.

## Installing the APK

Copy it to the phone and open it. Android will ask to allow installation from
that source; that is expected for a self-signed build.

## If the build fails

**`SDK location not found`** — the Android SDK step did not run or
`ANDROID_HOME` is unset. The workflow uses `android-actions/setup-android@v3`,
which sets it.

**Gradle runs out of memory** — lower `org.gradle.jvmargs` in
`android/gradle.properties`, or build a single ABI instead of universal.

**`INSTALL_FAILED_UPDATE_INCOMPATIBLE`** on the phone — the installed build was
signed with a different key. Uninstall it first. This is the symptom of
switching between debug-signed and release-signed builds.

**A native module is missing at runtime** — the autolinking step did not pick
it up. Check that the package is in `apps/mobile/package.json`, not only in the
root, since `expo prebuild` reads the app's own manifest.

## What is not covered

- **iOS.** The app has `ios.bundleIdentifier` and background audio configured,
  but no iOS build has been run. React Native code is portable; the audio module
  wiring is not tested.
- **Play Store submission.** `eas submit` is configured but has never been used.
  A store listing, privacy policy and content rating are all still missing.
- **Over-the-air updates.** `expo-updates` is not installed. Every change needs
  a new APK.
