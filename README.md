# ChoreoStage

Development and verification follow [the fixed workflow](docs/development-workflow.html), the single offline reference for required steps, acceptance criteria, commands, and the latest evidence. Read it before making changes.

ChoreoStage is an iPhone-first formation-analysis app for fixed-camera dance videos. The retained product loop is intentionally small:

1. Import a local video and enter the dancer count.
2. Run offline iOS pose analysis.
3. Review generated formations and uncertain identity intervals.
4. Edit formations and timeline markers.
5. Save, share, import, and reopen a `.dance` project while keeping the source video outside the project file.

The browser build is a Windows layout and state-flow preview, not a product target. Android and iPad-specific delivery are outside the current milestone.

## Current status

The JavaScript/TypeScript app, native-module source, native resources, EAS inputs, and retained regression suites are verifiable on Windows. The remaining delivery milestone is the signed physical-iPhone T-104 evidence gate described in [docs/product-status.md](docs/product-status.md).

Automatic formation analysis is experimental. Apple Vision 2D and MediaPipe remain explicit build profiles until paired real-video device evidence selects a production default.

The complete pre-consolidation repository is recoverable from checkpoint commit `89d70f9`.

## Local setup

```powershell
npm.cmd ci
npm.cmd run typecheck
```

For a Windows UI preview with mock native analysis:

```powershell
$env:EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE="1"
npm.cmd run web
```

To verify the production Web bundle used for this preview:

```powershell
npx.cmd expo export --platform web --output-dir .tmp-web-export
```

This preview exercises the shared editor, formation generation, timeline, persistence, and `.dance` flow. It does not execute Swift, Apple Vision, MediaPipe iOS, code signing, or real-device media behavior.

## iOS development build

The local `choreo-pose` Expo module requires a custom native build; Expo Go cannot load it. The `development` profile is a development client for Metro-driven development sessions, while the standalone `preview` profile embeds the app bundle for installation without Metro or a connected development computer. The default development profile embeds Apple Vision 2D explicitly:

```powershell
npx.cmd eas-cli build --platform ios --profile development
```

Use the paired profile for a separate MediaPipe evidence build:

```powershell
npx.cmd eas-cli build --platform ios --profile development-mediapipe
```

An internal iOS device build requires Apple signing and a registered device. After installation, enable Developer Mode when iOS requests it.

The MediaPipe model must remain present and non-empty at:

```text
modules/choreo-pose/ios/Resources/pose_landmarker_lite.task
```

## iPhone preview build

Use the Vision preview profile for a signed internal build that runs without Metro or a connected development computer:

```powershell
npx.cmd eas-cli build --platform ios --profile preview
```

After a successful preview build, open its EAS build page on the registered iPhone and click **Install**.

The preview IPA installs only on iPhones included in its ad hoc provisioning profile. It is not a TestFlight or App Store release.

## Verification

Run the required verification entry from the repository root. See [the workflow command matrix](docs/development-workflow.html#commands) for scope and [the latest verification record](docs/development-workflow.html#latest) for actual results:

```powershell
npm.cmd run verify:workflow
npm.cmd run verify:ios-input
```

`verify:ios-input` includes `verify:workflow`. Timestamped logs and JSON reports are written under `.tmp-tests/verification/`. Passing these commands proves repository and Windows-verifiable build inputs only. It does not complete T-104.

## Reference

- [Product status and next gate](docs/product-status.md)
- [iOS native auto-formation operator guide](docs/ios-native-auto-formation.md)
- [Native engine evaluation boundary](docs/native-direction-evaluation.md)
- [Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/)
- [EAS Build](https://docs.expo.dev/build/introduction/)

## License

ChoreoStage 以 GNU Affero General Public License v3.0 发布，见 [LICENSE](LICENSE)；随 App 分发的第三方组件与模型许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
