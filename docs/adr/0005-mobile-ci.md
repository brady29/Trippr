# 0005. Generate the Capacitor Android project in CI instead of committing it

**Status:** accepted, 2026-12-16

## Context

The app is a Capacitor shell around gadaboo.ca. Its native pieces (share intent filters, `MainActivity`, the iOS share
extension) live in `apps/mobile/native/`, and the README asked for `npx cap add android` to be run by hand, the pieces
pasted in, and the generated folder committed. That never happened, so the app had never been built.

## Decision

`scripts/apply-native.mjs` applies `native/android` to a generated project and can run again safely. CI
(`mobile-check.yml`) generates the project, applies the pieces and builds an unsigned debug APK on every change to
`apps/mobile`, with no secrets. The signed workflow generates the project the same way.

## Consequences

- The Android build is checked on every change, without store accounts or signing keys.
- iOS still needs a Mac and a committed `ios/` folder: Xcode targets (the share extension) aren't scriptable the same
  way.
- The script was tested on Capacitor's own Android template; the first Gradle build runs in CI.
