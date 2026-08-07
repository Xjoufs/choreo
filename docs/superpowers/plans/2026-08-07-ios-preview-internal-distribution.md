# iOS Preview Internal Distribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce a signed Vision iPhone preview build that installs directly and runs without Metro or a connected development computer.

**Architecture:** Add one EAS `preview` profile beside the existing development profiles. Extend the existing iOS readiness report as the single configuration gate, then build the same retained application as an ad hoc internal-distribution IPA and record the exact artifact evidence.

**Tech Stack:** Expo SDK 54, EAS Build, Node.js readiness scripts, Swift local Expo module, PowerShell.

## Global Constraints

- Keep `development` unchanged with `developmentClient: true`.
- Set `preview.distribution` to `internal` and do not set `preview.developmentClient` to `true`.
- Set `preview.ios.simulator` to `false`.
- Set `preview.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE` to `vision-2d`.
- Keep `production`, application behavior, routes, persistence formats, and native recognition behavior unchanged.
- Do not add TestFlight, App Store submission, MediaPipe preview, or EAS Update work.

---

### Task 1: Lock the standalone preview profile behind the iOS readiness gate

**Files:**
- Modify: `tests/checkIosNative.test.mjs`
- Modify: `scripts/check-ios-native.mjs`
- Modify: `eas.json`

**Interfaces:**
- Consumes: `createIosNativeReadinessReport(rootDir): Promise<{ ok: boolean, checks: Array<Check> }>` and the existing `eas.json` build-profile shape.
- Produces: readiness checks named `eas-preview-profile` and `eas-preview-vision`, plus `build.preview` for EAS CLI.

- [ ] **Step 1: Add failing preview-profile assertions and negative fixtures**

Add these assertions after the current EAS engine assertions in `tests/checkIosNative.test.mjs`:

```js
assert.equal(
  ready.checks.some((check) => check.id === "eas-preview-profile" && check.ok),
  true,
  "preview must be an internal standalone physical-iPhone build",
);
assert.equal(
  ready.checks.some((check) => check.id === "eas-preview-vision" && check.ok),
  true,
  "preview must embed the Vision engine explicitly",
);

const devClientPreviewRoot = await createProject({ previewDevelopmentClient: true });
const devClientPreview = await createIosNativeReadinessReport(devClientPreviewRoot);
assert.equal(
  devClientPreview.checks.some((check) => check.id === "eas-preview-profile" && !check.ok),
  true,
  "preview must reject developmentClient true",
);

const wrongPreviewEngineRoot = await createProject({ previewEngine: "mediapipe" });
const wrongPreviewEngine = await createIosNativeReadinessReport(wrongPreviewEngineRoot);
assert.equal(
  wrongPreviewEngine.checks.some((check) => check.id === "eas-preview-vision" && !check.ok),
  true,
  "preview must reject a non-Vision engine",
);
```

- [ ] **Step 2: Run the readiness test and verify the new contract fails**

Run:

```powershell
npm.cmd run test:ios-native-check
```

Expected: FAIL because `eas-preview-profile` and `eas-preview-vision` do not exist.

- [ ] **Step 3: Add the fixture profile and production readiness checks**

Add this profile to the `eas.json` fixture created by `createProject`:

```js
preview: {
  distribution: "internal",
  developmentClient: options.previewDevelopmentClient,
  env: {
    EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE: options.previewEngine ?? "vision-2d",
  },
  ios: {
    simulator: false,
  },
},
```

Add these checks to `scripts/check-ios-native.mjs` after the existing development profile check:

```js
checks.push(
  easJson?.build?.preview?.distribution === "internal" &&
    easJson?.build?.preview?.developmentClient !== true &&
    easJson?.build?.preview?.ios?.simulator === false
    ? pass("eas-preview-profile", "EAS preview profile", "preview is a standalone internal physical-iPhone build.")
    : fail(
        "eas-preview-profile",
        "EAS preview profile",
        "preview is missing, targets a simulator, or enables the development client.",
        "Set build.preview.distribution to internal, omit developmentClient true, and set build.preview.ios.simulator to false.",
      ),
);

checks.push(
  easJson?.build?.preview?.env?.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE === "vision-2d"
    ? pass("eas-preview-vision", "EAS preview Vision engine", "preview embeds the explicit vision-2d engine selection.")
    : fail(
        "eas-preview-vision",
        "EAS preview Vision engine",
        "preview does not select vision-2d on the remote builder.",
        "Set build.preview.env.EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE to vision-2d.",
      ),
);
```

Add the same valid `preview` profile to the repository `eas.json`, omitting the `developmentClient` key entirely.

- [ ] **Step 4: Run focused checks and verify the profile passes**

Run:

```powershell
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
npx.cmd expo config --type public
```

Expected: all commands exit 0; the readiness report includes `OK EAS preview profile` and `OK EAS preview Vision engine`.

- [ ] **Step 5: Commit the tested preview contract**

```powershell
git add -- eas.json scripts/check-ios-native.mjs tests/checkIosNative.test.mjs
git commit -m "build: add standalone iOS preview profile"
```

### Task 2: Document and verify the independent-install workflow

**Files:**
- Modify: `README.md`
- Modify: `docs/product-status.md`

**Interfaces:**
- Consumes: the `preview` profile and readiness IDs from Task 1.
- Produces: one operator command for standalone iPhone builds and an honest delivery boundary before device acceptance.

- [ ] **Step 1: Document the preview command and distinguish it from development builds**

Add a section to `README.md` stating that `preview` embeds the app bundle and runs without Metro:

````markdown
## iPhone preview build

Use the Vision preview profile for a signed internal build that runs without Metro or a connected development computer:

```powershell
npx.cmd eas-cli build --platform ios --profile preview
```

The preview IPA installs only on iPhones included in its ad hoc provisioning profile. It is not a TestFlight or App Store release.
````

Update `docs/product-status.md` so the next T-104 action requests the preview build rather than the development-client build, without claiming installation or runtime acceptance.

- [ ] **Step 2: Run the complete local evidence suite**

Run:

```powershell
npm.cmd run test:product-boundary
npm.cmd run test:video-playback
npm.cmd run typecheck
npm.cmd run test:recognition-evaluation
npm.cmd run test:native-evaluation-config
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
npx.cmd expo config --type public
npx.cmd expo export --platform web --output-dir .tmp-web-export
git diff --check
```

Expected: every command exits 0; the Web export reports a completed bundle.

- [ ] **Step 3: Commit the operator documentation**

```powershell
git add -- README.md docs/product-status.md
git commit -m "docs: document standalone iPhone preview"
```

### Task 3: Build, verify, and record the signed preview IPA

**Files:**
- Modify after successful build: `docs/product-status.md`

**Interfaces:**
- Consumes: committed `build.preview`, registered iPhone provisioning, and EAS project `@wwwwwinter/choreo-stage`.
- Produces: one EAS build with `buildProfile=preview`, `status=FINISHED`, `isForIosSimulator=false`, a non-empty IPA URL, and a source commit equal to the pre-build `HEAD`.

- [ ] **Step 1: Start the preview build from a clean committed tree**

Run:

```powershell
git status --short --branch
$env:npm_config_cache=(Join-Path (Get-Location) '.npm-cache')
npx.cmd --yes eas-cli build --platform ios --profile preview --non-interactive
```

Expected: Git shows only the user's pre-existing untracked files; EAS uploads the project, waits, and finishes successfully with an installation URL.

- [ ] **Step 2: Query and validate the exact remote build**

Run this immediately after the build command:

```powershell
$sourceCommit=(git rev-parse HEAD).Trim()
$builds=eas.cmd build:list --platform ios --limit 10 --non-interactive --json | ConvertFrom-Json
$build=$builds | Where-Object { $_.buildProfile -eq 'preview' -and $_.gitCommitHash -eq $sourceCommit } | Select-Object -First 1
if (-not $build) { throw 'No preview build matches the current commit.' }
if ($build.status -ne 'FINISHED') { throw "Preview build status is $($build.status)." }
if ($build.isForIosSimulator) { throw 'Preview build targets the simulator.' }
if (-not $build.artifacts.buildUrl.EndsWith('.ipa')) { throw 'Preview build has no IPA artifact.' }
$build | Select-Object id,status,buildProfile,gitCommitHash,isForIosSimulator,@{Name='ipa';Expression={$_.artifacts.buildUrl}} | Format-List
```

Expected: all guards pass and the output identifies the finished preview build and IPA.

- [ ] **Step 3: Record only the verified build evidence**

Update `docs/product-status.md` with the actual `$build.id`, `$sourceCommit`, preview profile, remote Apple signing, registered-device provisioning, and installation link. Retain the explicit statement that physical installation and real-media behavior are not yet verified.

- [ ] **Step 4: Commit the build record and verify final state**

```powershell
git add -- docs/product-status.md
git commit -m "docs: record standalone iOS preview build"
npm.cmd run test:ios-native-check
npm.cmd run check:ios-native
git diff 89d70f9..HEAD --check
git status --short --branch
```

Expected: checks exit 0; only the user's pre-existing untracked files remain; the final source and build evidence are recoverable from Git history.
