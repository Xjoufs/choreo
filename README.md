# ChoreoStage

New here? Start with [the one-page architecture overview](docs/architecture.md): the six-step pipeline, what each directory owns, the vocabulary, and the known traps.

Development and verification follow [the fixed workflow](docs/development-workflow.html), the single offline reference for required steps, acceptance criteria, commands, and the latest evidence. Read it before making changes.

ChoreoStage is an iPhone-first formation-analysis app for fixed-camera dance videos. The retained product loop is intentionally small:

1. Import a local video and enter the dancer count.
2. Run offline iOS pose analysis.
3. Review generated formations and uncertain identity intervals.
4. Edit formations and timeline markers.
5. Save, share, import, and reopen a `.dance` project while keeping the source video outside the project file.

The browser build is a Windows layout and state-flow preview, not a product target. The layout also adapts to iPad (with Apple Pencil) and the foldable iPhone; Android is outside the current milestone.

## Current status

The JavaScript/TypeScript app, native-module source, native resources, EAS inputs, and retained regression suites are verifiable on Windows. The remaining delivery milestone is the signed physical-iPhone T-104 evidence gate described in [docs/product-status.md](docs/product-status.md).

Automatic formation analysis is experimental. The Core ML engine (`coreml`, the in-house `pose-960` model) is the production default; Apple Vision 2D (`vision-2d`) stays as the fallback build profile until physical-iPhone T-104 evidence confirms Core ML.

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

This preview exercises the shared editor, formation generation, timeline, persistence, and `.dance` flow. It does not execute Swift, Core ML, Apple Vision, code signing, or real-device media behavior.

## iOS development build

The local `choreo-pose` Expo module requires a custom native build; Expo Go cannot load it. The `development` profile is a development client for Metro-driven development sessions, while the standalone `preview` profile embeds the app bundle for installation without Metro or a connected development computer. The default development profile embeds the Apple Vision 2D fallback explicitly:

```powershell
npx.cmd eas-cli build --platform ios --profile development
```

Use the Core ML profile for the production engine:

```powershell
npx.cmd eas-cli build --platform ios --profile development-coreml
```

An internal iOS device build requires Apple signing and a registered device. After installation, enable Developer Mode when iOS requests it.

The Core ML model is not tracked in git. It must be present before any build, and `scripts/check-coreml-model.mjs` (run as `eas-build-pre-install`) checks its bytes and SHA-256 against the recorded manifest:

```text
modules/choreo-pose/ios/Resources/pose-960.mlpackage
```

## iPhone preview build

Use the Core ML preview profile for a signed internal build that runs without Metro or a connected development computer:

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

`verify:workflow` runs the type check and the whole test suite (`npm test`), including the architecture guard in `tests/architecture.test.mjs`; `verify:ios-input` includes `verify:workflow`. Pull requests and pushes to `main` run the same checks in `.github/workflows/ci.yml`. Timestamped logs and JSON reports are written under `.tmp-tests/verification/`. Passing these commands proves repository and Windows-verifiable build inputs only. It does not complete T-104.

## Reference

Research records (`docs/research`, fixed-camera identity study 2026-10-13 to 2026-11-11, T1/T2 results and the Core ML export record) left the main branch on 2026-11-19 and are kept in tag `research-archive-2026-11-19`. Read one file with `git show research-archive-2026-11-19:docs/research/fixed-camera/STATUS.md`, or check out the whole tree with `git worktree add ../choreo-research research-archive-2026-11-19`. The research tools in `tools/research` and the identity-port reference dumper stay on the main branch.

- [Product status and next gate](docs/product-status.md)
- [iOS native auto-formation operator guide](docs/ios-native-auto-formation.md)
- [Native engine evaluation boundary](docs/native-direction-evaluation.md)
- [Expo development builds](https://docs.expo.dev/develop/development-builds/introduction/)
- [EAS Build](https://docs.expo.dev/build/introduction/)

## License

ChoreoStage 以 GNU Affero General Public License v3.0 发布，见 [LICENSE](LICENSE)；随 App 分发的第三方组件与模型许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
