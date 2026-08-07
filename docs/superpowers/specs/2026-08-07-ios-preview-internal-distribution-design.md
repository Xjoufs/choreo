# iOS Preview Internal Distribution Design

Date: 2026-08-07

## Goal

Produce a signed iPhone build that runs without Metro or a connected development computer. The build is for direct installation on the already registered iPhone, not TestFlight or App Store release.

## Build Profiles

- Keep `development` unchanged for Expo development-client work.
- Add a `preview` profile with internal distribution, a physical-iPhone target, and the explicit `vision-2d` native pose engine.
- Do not enable `developmentClient` in `preview`; its false default is part of the acceptance boundary.
- Keep `production` unchanged and out of scope.

## Runtime Boundary

The preview build retains the current formation-analysis product and embeds its JavaScript bundle. It must start independently after installation and must not require Metro, Expo Go, or a development launcher connection. No product features, routes, native recognition behavior, or persistence formats change.

## Verification

1. Extend the existing iOS configuration checker and its negative fixtures to require:
   - `preview.distribution` is `internal`;
   - `preview.developmentClient` is not `true`;
   - `preview.ios.simulator` is `false`;
   - `preview` embeds `EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE=vision-2d`.
2. Run the existing product-boundary, playback, TypeScript, recognition, native-evaluation, iOS-readiness, Expo-config, and Web-export checks.
3. Run `eas build --platform ios --profile preview --non-interactive`.
4. Accept the delivery build only when EAS reports `FINISHED`, the artifact is an IPA, the build is not for the simulator, and the source commit matches the preview configuration commit.

## Device Handoff

Open the EAS installation link on the registered iPhone and install the preview build. Physical-device acceptance remains a human step: launch without Metro, import a real video, run Vision analysis, review and edit a formation, save/share a `.dance` file, import it again, reselect the source video, and reopen the project.

## Non-goals

- TestFlight or App Store submission.
- MediaPipe comparison build.
- EAS Update channels or over-the-air updates.
- New application behavior or UI work.
- Removing `expo-dev-client`, which remains required by the development profile.
