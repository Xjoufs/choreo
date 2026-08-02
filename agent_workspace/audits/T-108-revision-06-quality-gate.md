# T-108 Revision 06 Quality Gate

## Decision

`rejected -> worker`

All four fresh Windows commands pass and native readiness reports 22/22.
However, source inspection found a deterministic Swift compile failure that
the static checker does not cover.

## Finding

`modules/choreo-video-focus/ios/FocusManifestStore.swift` declares:

```swift
private func jobDirectory(jobId: String) throws -> URL
```

`modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift` calls that method
from a different file while building the preview directory. Swift `private`
does not allow this cross-file access.

## Required return

- Make `jobDirectory` module-internal while preserving job-ID validation and
  Application Support containment.
- Add a structure-scoped readiness condition and destructive mutation that
  rejects reintroducing `private`.
- Do not change preview behavior or any unrelated product code.

## Evidence boundary

Windows static checks still cannot compile Swift. The correction prevents one
known compile failure but does not replace Xcode or signed-device validation.

