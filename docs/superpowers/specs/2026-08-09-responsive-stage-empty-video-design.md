# Responsive Formation Stage and Empty Video State Design

Date: 2026-08-09

## Goal

Make the dedicated formation editor use the available screen as a real work
surface, while making the no-video state direct and entirely Chinese.

## Approved behavior

### Empty video state

- When no real video is associated with the project, the video display shows
  only the centered text `请导入视频`.
- The placeholder film icon, `No Video Loaded`, the Home-screen instruction,
  mock-playing indicator, and inactive player controls are hidden.
- The existing `选择视频` and `手动创建队形` actions remain unchanged and
  reachable.
- Loaded, loading, playback-error, relink, and compact formation-reference
  behavior remain unchanged.

### Formation stage sizing

- The stage remains square and centered.
- Its target side length is the smallest of:
  - 72 percent of the current window height;
  - the current window width minus 24 px for the existing horizontal margins;
  - a 760 px desktop cap.
- The computed size is never negative.
- Phone layouts therefore remain nearly full-width without horizontal
  overflow; wider screens receive a materially larger editing surface.
- Stage colors, labels, dancer rendering, drag behavior, navigation, header,
  footer, and video-reference panel remain unchanged.

## Alternatives considered

1. Keep the 400 px cap and change only the placeholder copy. Rejected because
   it leaves the full-screen editor visually subordinate on desktop.
2. Use a breakpoint with one fixed mobile size and one fixed desktop size.
   Rejected because it creates abrupt size jumps and performs poorly on short
   laptop windows.
3. Measure the remaining editor container after every layout change. Rejected
   as unnecessary complexity for the current square-stage requirement.

The approved viewport-based formula is the smallest change that behaves
continuously across phones, laptops, and large desktop windows.

## Accessibility and interaction

- The empty-state text is exposed as normal readable text and does not pretend
  that playback controls are available.
- Enlarging the stage improves dancer target visibility and drag precision on
  larger screens.
- Existing accessible labels and minimum-size buttons outside these two scoped
  surfaces are preserved.

## Verification

- Add a failing boundary test for the responsive stage formula and for removal
  of the obsolete 400 px cap.
- Add a failing boundary test that the no-video placeholder contains only
  `请导入视频` and that player controls are gated on a real video.
- Run guided workflow, video playback, product-boundary, recognition, iOS
  source, Metro/Hermes, TypeScript, and diff checks.
- Visually verify at 390 x 844 and 1934 x 1216. Confirm the phone has no
  horizontal overflow, the desktop stage grows materially, and the empty
  video state contains no old English copy or inactive controls.

## Out of scope

- Changes to video import, playback, relink, analysis, or persistence logic.
- Changes to stage aspect ratio, zoom, pan, dancer design, or editor chrome.
- A new EAS build before browser and automated verification pass.
