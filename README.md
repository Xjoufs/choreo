# ChoreoStage

T-010 technical baseline: the root directory is the Expo / React Native mobile app workspace.

> **当前产品范围：** 只面向 iPhone。iPad 专用布局留到后续阶段；Web 和 Android 不再作为产品目标。仓库中的 Web 代码只用于 Windows 上的共享 UI 预览和历史回归，不代表可发布的 Web 产品。

> 📖 **协作与发布指南**：[docs/COLLABORATION.md](docs/COLLABORATION.md) — GitHub Desktop 操作、分支与 PR 工作流、Expo Go 测试、EAS 打包、Web 发布及账号说明。

## Stack

- Expo SDK 54
- React Native 0.81.5
- React 19
- TypeScript strict mode
- Windows development preview through `react-native-web` (not a product target)
- `expo-asset` included for Expo web/font asset resolution
- iOS native auto-formation recognition through the local `choreo-pose` Expo module

## Run

Install dependencies from the project root:

```powershell
npm.cmd install
```

On Windows, render the shared iPhone UI for development inspection only:

```powershell
npm.cmd run web
```

Run type checking:

```powershell
npm.cmd run typecheck
```

The iOS entry point requires macOS/Xcode for a local run. On Windows, use EAS cloud builds after Apple Developer enrollment becomes active:

```powershell
npm.cmd run ios
```

## iOS Native Auto-Formation Evaluation

The active product direction is iOS-first and native. After video upload, Native Studio asks for dancer count, runs offline pose analysis through `ChoreoPose.analyzeVideo`, and creates editable `Formation` records plus transition intervals for the existing timeline.

The native module currently exposes two explicit evaluation engines:

- `vision-2d`: Apple Vision 2D body pose detection.
- `mediapipe`: MediaPipe Pose Landmarker in video mode.

Both engines normalize to one contract and pass through native `VNTrackObjectRequest` identity tracking. TypeScript consumes the resulting `trackId`; it does not reassign dancers by nearest position. Lost, reacquired, low-confidence, and legacy identities remain visible through `needsReview` and `identityBreaks`.

Generated analysis is stored as a preview first. Applying it can replace the current formation set only after an explicit action; undo/redo restores formations, markers, analysis metadata, and transitions together. Native `.dance` export writes a real project file and opens the system share sheet, while import uses the system document picker and asks the user to reselect the non-embedded source video.

No production winner is selected yet. Automatic analysis remains experimental until all ten external videos and the physical-device acceptance in `docs/recognition-evaluation-runbook.md` are complete.

Expo Go is not enough for this path because `ChoreoPose` links native iOS libraries. Use an EAS iOS build or local prebuild/native run instead:

```powershell
npm.cmd install
npx eas build --platform ios --profile development
```

Until evaluation selects a production default, set the engine explicitly for each development build/run:

```powershell
$env:EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE="vision-2d" # or mediapipe
```

The native bridge lives in `modules/choreo-pose`. Before building iOS, add the MediaPipe task model at:

```text
modules/choreo-pose/ios/Resources/pose_landmarker_lite.task
```

Reference docs:
- [Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/)
- [EAS Build](https://docs.expo.dev/build/introduction/)
- [Apple Vision 2D body pose](https://developer.apple.com/documentation/vision/vndetecthumanbodyposerequest)
- [Apple Vision object tracking](https://developer.apple.com/documentation/vision/vntrackobjectrequest)
- [MediaPipe iOS Pose Landmarker sample](https://github.com/google-ai-edge/mediapipe-samples/tree/main/examples/pose_landmarker/ios)

`services/recognition-service`, Docker YOLO Pose, and browser MediaPipe are retained only as experimental regression references. The Web Debug panel is hidden by default; set `EXPO_PUBLIC_CHOREO_EXPERIMENTAL_WEB_CV=1` only when intentionally exercising that legacy path.

Without Apple signing, use the local mock native flow only to validate UI/data plumbing:

```powershell
$env:EXPO_PUBLIC_CHOREO_MOCK_NATIVE_POSE="1"
npm.cmd run web
```

Validation commands:

```powershell
npm.cmd run typecheck
npm.cmd run test:recognition-evaluation
npm.cmd run test:native-evaluation-config
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
```

## Draft Decision

The paused Expo Studio Editor draft is retained in the root app as the first runnable mobile baseline.
It is not counted as completion for later feature tasks such as video import, recognition contracts, stage calibration, editing, save/export, or QA.

## iPhone Focused-Person Video

The isolated `/focus-video` route imports a local video, lets the user select
the target person, requires review of uncertain intervals, previews the shared
crop/privacy compositor, and exports either the source aspect or `9:16`.
Completed output can be saved to Photos or shared to Files. This workflow does
not import formation, timeline, project-storage, or `.dance` state.

Expo Go cannot load the local `choreo-video-focus` module. The A1 handoff
requires the checked-in non-simulator EAS `development` profile and a
development build:

```powershell
npx.cmd expo config --type public
eas.cmd build --platform ios --profile development
```

Do not start the signed build as part of the Windows A1 gate. The exact
physical-device fixtures and measurements are in
[`docs/ios-focused-person-video-runbook.md`](docs/ios-focused-person-video-runbook.md).
Windows tests, Web screenshots, Expo config resolution, and EAS CLI
availability do not prove Swift compilation, signed installation, real-iPhone
runtime, privacy, media quality, audio sync, memory, heat, or interruption
behavior.
