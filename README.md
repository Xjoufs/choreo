# Visualizing Dance Choreography

T-010 technical baseline: the root directory is the Expo / React Native mobile app workspace.

> 📖 **协作与发布指南**：[docs/COLLABORATION.md](docs/COLLABORATION.md) — GitHub Desktop 操作、分支与 PR 工作流、Expo Go 测试、EAS 打包、Web 发布及账号说明。

## Stack

- Expo SDK 53
- React Native 0.79.6
- React 19
- TypeScript strict mode
- Web preview through `react-native-web`
- `expo-asset` included for Expo web/font asset resolution

## Run

Install dependencies from the project root:

```powershell
npm.cmd install
```

Start a preview:

```powershell
npm.cmd run web
```

Run type checking:

```powershell
npm.cmd run typecheck
```

Native preview entry points are kept in `package.json`:

```powershell
npm.cmd run android
npm.cmd run ios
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
