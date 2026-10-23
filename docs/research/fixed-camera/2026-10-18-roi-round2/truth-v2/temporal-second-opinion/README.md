# Temporal second opinion: 23 snapshotted unresolved points

Independent second opinion only. Root must inspect and accept before merging.
All decisions retain `provenance=agent_reviewed`; none is human-reviewed.

- Sources: root's four `needs_human` points and B's 19 in stable checkpoint-03.
- Scope: setup frame 159 and each listed frame plus/minus one 10 Hz sample.
- Viewing: authorized `blind_review.open_review` RAM FrameReader; actual
  `nodeRepl.emitImage` for 57 renders (35 context/zoom, 22 red-overlay QA).
- No source frame, crop, PNG, or video was written. `receipts.json` contains
  frame/render hashes and command metadata only.
- `decisions.json`: 20 visible, one occluded (#175), two unresolved (#124/#139).
- #352 is explicitly a visible head/torso core partial box. Ambiguous crossed
  forearms were not invented. This is not a claim that full limb geometry is solved.
- #124's first proposed box was rejected after red QA because it mostly enclosed
  foreground ID2. #342's first top boundary borrowed the prior frame's raised hand;
  the corrected center-frame box was re-rendered and viewed.
- Every final visible box has an actual matching emitted red-overlay QA receipt.
- `proposed-decisions.before-QA-pass1.json` retains rejected first proposals.
- No GT scoring, candidate adjustment, identity allocation for studio06, sealed
  media, or modification of root/B decisions was performed in this task.

`REVIEW_FREEZE.json` binds all inputs and decisions. `transaction/` is an isolated
data-copy transaction; its baseline is our pre-QA proposal, NOT any old truth file.
The baseline/modified/rollback checks inspect the same indices and input format.
Main candidate and legacy-score final artifacts remain unchanged.
