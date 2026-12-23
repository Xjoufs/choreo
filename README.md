# ChoreoStage

ChoreoStage is an iPhone-first formation-analysis app for fixed-camera dance videos. The retained product loop is intentionally small:

1. Import a local video and enter the dancer count.
2. Run offline iOS pose analysis.
3. Review generated formations and uncertain identity intervals.
4. Edit formations and timeline markers.
5. Save, share, import, and reopen a `.dance` project while keeping the source video outside the project file.

The browser build is a Windows layout and state-flow preview, not a product target. The layout also adapts to iPad (with Apple Pencil) and the foldable iPhone; Android is outside the current milestone.

Automatic formation analysis is experimental until the physical-iPhone gate in [docs/product-status.md](docs/product-status.md) is closed.

## Where to read

| Question | Document |
| --- | --- |
| How is the code organised? Start here. | [docs/architecture.md](docs/architecture.md) |
| What are the rules of each pipeline step, and why? | [docs/algorithms/](docs/algorithms/) |
| How do I make, verify and record a change? | [docs/development-workflow.md](docs/development-workflow.md) |
| What was verified, when, on what? | [docs/verification-log/](docs/verification-log/) |
| Why is the architecture guarded this way? | [docs/adr/](docs/adr/) |
| What did the December 2026 clean-up change, and what is still open? | [docs/refactor/progress.md](docs/refactor/progress.md), [docs/refactor/task-pool.md](docs/refactor/task-pool.md) |
| What is the current milestone? | [docs/product-status.md](docs/product-status.md) |
| Native module, engines, iOS builds, engine evaluation | [docs/ios-native-auto-formation.md](docs/ios-native-auto-formation.md) |
| Original frozen design of naming and the precheck | [docs/video-identity-import.md](docs/video-identity-import.md) |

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

A real iPhone needs a custom native build, because Expo Go cannot load the local `choreo-pose` module: see [Builds](docs/ios-native-auto-formation.md#builds).

## Verification

```powershell
npm.cmd run verify:workflow
npm.cmd run verify:ios-input
```

`verify:workflow` runs the type check and the whole test suite, including the architecture guard in `tests/architecture.test.mjs`; `verify:ios-input` adds the iOS build inputs. Pull requests and pushes to `main` run the same checks in `.github/workflows/ci.yml`. Passing them proves repository and Windows-verifiable build inputs only.

## What left the main branch

- The repository before the 2026-08 consolidation: commit `89d70f9`.
- Finished plans, specs, audits and QA notes: `docs/superpowers`, `docs/github-migration*`, `design-qa.md`. History only, not current rules.
- Research records (`docs/research`, fixed-camera identity study 2026-10-13 to 2026-11-11, T1/T2 results and the Core ML export record): tag `research-archive-2026-11-19`. Read one file with `git show research-archive-2026-11-19:docs/research/fixed-camera/STATUS.md`, or check out the whole tree with `git worktree add ../choreo-research research-archive-2026-11-19`. The research tools in `tools/research` and the identity-port reference dumper stay on the main branch.

## License

ChoreoStage 以 GNU Affero General Public License v3.0 发布，见 [LICENSE](LICENSE)；随 App 分发的第三方组件与模型许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
