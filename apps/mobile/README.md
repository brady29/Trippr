# Gadaboo for iOS and Android

The Gadaboo app (spec feature 8, `docs/mindtrip-features-spec.md`) is a [Capacitor](https://capacitorjs.com) shell
that loads `https://gadaboo.ca` and adds what a website can't do well on a phone:

| Plugin | Used for | In the web app |
|---|---|---|
| `@capacitor/camera` | The camera page: better capture, HEIC handled | `lib/native.ts` `takePhoto` |
| `@capacitor/push-notifications` | Notices by FCM (Android) and APNs (iPhone) | `registerNativePush`, `onNativeNotificationTap` |
| `@capacitor/geolocation` | "Pin it where I am" on What's this, Near me | `currentPosition` |
| `@capacitor/share` | Sending share links | `shareLink` |
| `@capacitor/haptics` | A tap when the camera has read a photo | `tap` |
| `@capacitor/app` | Links opened from outside (`ca.gadaboo.app://...`) | `onAppLink` |
| Share Extension (iOS), intent filter (Android) | Sharing TikToks, links and screenshots into Gadaboo | the `/share` page |

There is one codebase: the web app finds `window.Capacitor` and uses the plugins, and falls back to browser APIs
everywhere else. Every web release reaches the app at once. A new app build is only needed when this folder changes.

This folder is **not** part of the pnpm workspace (`pnpm-workspace.yaml` leaves it out), so `pnpm install`, `pnpm build`,
`pnpm typecheck` and CI don't touch it. It installs on its own with npm.

## What the owner has to do

These need a person, a payment and sometimes a Mac. None of it is done yet.

1. **Apple Developer Program**, US$99 a year: <https://developer.apple.com/programs/enroll/>. Sign up as an individual or
   an organisation (an organisation needs a D-U-N-S number and takes longer). Then in App Store Connect, create the app
   with bundle id `ca.gadaboo.app` and a second bundle id `ca.gadaboo.app.share` for the share extension.
2. **Google Play Console**, US$25 once: <https://play.google.com/console/signup>. Create the app `ca.gadaboo.app`. New
   personal accounts must run a closed test with at least 12 testers for 14 days before production; the internal track
   works straight away.
3. **Firebase project** (free) for push: add an Android app `ca.gadaboo.app` (download `google-services.json`) and, if
   iPhones should get push through FCM too, an iOS app with your APNs key uploaded. Create a service account key with
   the Firebase Cloud Messaging role: that JSON is the API's `FCM_SERVICE_ACCOUNT` secret (see `docs/operations.md`).
4. **Signing keys**, made on your own machine and kept out of the repo: an Android upload keystore
   (`keytool -genkeypair -v -keystore gadaboo-upload.jks -alias gadaboo -keyalg RSA -keysize 2048 -validity 10000`),
   and on a Mac an Apple Distribution certificate and App Store provisioning profiles for both bundle ids.
5. **GitHub secrets** for `.github/workflows/mobile.yml` (Settings > Secrets and variables > Actions):

   | Secret | What |
   |---|---|
   | `ANDROID_KEYSTORE_BASE64` | `base64 -w0 gadaboo-upload.jks` |
   | `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | From step 4 |
   | `GOOGLE_SERVICES_JSON` | The Firebase Android config file's contents |
   | `PLAY_SERVICE_ACCOUNT_JSON` | A Google Play service account key with release rights (only to upload) |
   | `APPLE_TEAM_ID` | Your 10-character team id |
   | `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_KEY_P8_BASE64` | An App Store Connect API key (App Manager role) |
   | `IOS_DIST_CERT_P12_BASE64`, `IOS_DIST_CERT_PASSWORD` | The distribution certificate, exported as .p12 |
   | `IOS_PROVISIONING_PROFILE_BASE64`, `IOS_SHARE_PROFILE_BASE64` | The two App Store profiles |

The workflow only runs when started by hand (Actions > Mobile app > Run workflow), and stops with a clear error while
a platform folder or a secret is missing.

## Making the platform folders

The Capacitor CLI wasn't installed where this folder was written, so `android/` and `ios/` aren't generated yet. Once,
on a machine with Node 22 (and a Mac with Xcode 16 and CocoaPods for iOS):

```sh
cd apps/mobile
npm install
npx cap add android
npx cap add ios          # Mac only
npx cap sync
```

Then apply the native pieces in `native/`:

- **Android:** `npm run apply:native` (`scripts/apply-native.mjs`) puts `native/android/AndroidManifest.share.xml`'s
  intent filters and permissions into the generated manifest and replaces `MainActivity.java` with
  `native/android/MainActivity.java`. It is safe to run again. CI does the same on every change to this folder
  (`.github/workflows/mobile-check.yml` builds an unsigned debug APK, no secrets needed), so `android/` doesn't have to
  be committed. The Capacitor 9 CLI needs Node 24. For push, add
  the Google services Gradle plugin as the [push notifications guide](https://capacitorjs.com/docs/apis/push-notifications)
  says (the workflow writes `google-services.json` from its secret).
- **iOS:** add the keys in `native/ios/Info.plist.additions.xml` to `ios/App/App/Info.plist`. In Xcode, under Signing &
  Capabilities, add Push Notifications and Background Modes > Remote notifications. Then add the share extension
  (below).

Commit `android/` and `ios/` (their `.gitignore` files keep build output out), and `package-lock.json`.

### Share Extension on iOS

iOS doesn't let web apps be share targets, so the share extension is the only way to share a TikTok or a link into
Gadaboo on an iPhone. In Xcode: File > New > Target > Share Extension, name it `GadabooShare`, bundle id
`ca.gadaboo.app.share`. Replace its `ShareViewController.swift` with `native/ios/ShareViewController.swift`, and in its
Info.plist set `NSExtensionActivationRule` to accept web URLs and text (`NSExtensionActivationSupportsWebURLWithMaxCount`
1, `NSExtensionActivationSupportsText` true). It opens `ca.gadaboo.app://share?text=...&url=...`, which the app sends to
`/share`.

Opening the app from an extension uses the responder chain, which Apple tolerates but doesn't document. If a future
iOS stops it, the fallback is an App Group (`group.ca.gadaboo.app`): the extension saves what was shared there and
says "Open Gadaboo to add it", and the app reads it on launch. Photos and PDFs from the share sheet are left for that
version too; links and text, which is what TikTok and Instagram share, work now.

### Sharing into Gadaboo on Android

The intent filters take text, links, photos and PDFs. `MainActivity` opens `/share?text=...` for text and links, and
hands photos and PDFs (up to 3, 10 MB each) to the page as a `gadaboo:shared-files` event, which `/share` picks up
(`lib/native.ts` `onHandedFiles`). From there the member picks a trip and it goes to that trip's inbox. The installed
web app on Android does the same through the manifest's `share_target` and the service worker.

## Before sending it to review

- **Guideline 4.2 (minimum functionality).** Apple rejects apps that are only a website in a frame. The native camera,
  the share extension and push are what make Gadaboo more than that, so they all ship in the first build, and the
  review notes should say so: "Point the camera at a menu to translate it with allergy flags; share a TikTok into
  Gadaboo from the share sheet; get push notifications for price drops and trip chat."
- **Sign-in in the WebView.** Clerk's email and password sign-in works inside the app's WebView. Google refuses OAuth in
  embedded WebViews (`disallowed_useragent`), so test "Continue with Google" on a real phone first. If Google says no:
  open sign-in in the system browser (`@capacitor/browser`, an `ASWebAuthenticationSession` on iOS), with a Clerk
  redirect URL of `ca.gadaboo.app://sso-callback`, and let `onAppLink` bring the member back into the app. Sign in with
  Apple then becomes required by App Store guideline 4.8 if Google sign-in is offered.
- **A demo account for the reviewers.** Give them the read-only demo, or a test account, in the review notes.
- **Privacy labels.** Camera photos aren't stored; location is only used when the member ticks "Pin it where I am"
  and is rounded to about 110 m. Push tokens are kept per member to send notices.
- **Push on iPhone.** The push plugin gives an APNs token on iPhone and an FCM token on Android. The API stores both
  (`POST /me/push-subscriptions` with `{kind, token}`), but sends only FCM so far. To reach iPhones through FCM, add
  `@capacitor-firebase/messaging` and register with it on iOS, so both platforms give FCM tokens.

## China

The app talks only to gadaboo.ca and the API, never to Google directly: see `docs/operations.md`, "Reaching Gadaboo
from China".
