# Independent core-geometry amendment: 310 and 355

Pending root acceptance. Original 23 decisions, first freeze, producer and all
57 prior receipts are unchanged. No GT/score read or algorithm prediction edit.

- 310: keep visible; replace the far-arm envelope `[772,431,963,608]` with the
  identifiable head/black-torso core `[889,441,944,608]`. The far-left arm is not
  used to expand this deliberately partial box across foreground gray ID2.
- 355: keep visible; identifiable gray tied-T/black inner layer/abdomen belong
  to ID2, established from actual setup and frames 2553/2556/2559. The upper
  diagonal hand is NOT independently verified as ID2 because of overlapping
  raised arms, especially foreground ID5. The old blanket limb-attribution
  wording is withdrawn. Use only the core `[969,474,1041,607]`.

Both are explicitly partial head/torso-core boxes, not complete limb envelopes.
Six fresh authorized RAM renders were actually emitted and viewed: two context
views and one red-overlay QA per index. No image/crop/video was persisted.
`receipts.json` records frame IDs, render SHA256, exact child command and exit.

`amendments.json` contains only these two proposed replacements. Its source
decisions SHA256 identifies the immutable first delivery. The four native roles
under `transaction/` extend that first transaction using a separate full-23 copy;
only indices 310 and 355 differ. Baseline and rollback inspect the original boxes,
modified inspects the new core boxes. All three real commands exit 0; restored
hash equals the original. A real git patch application reconstructs modified
bytes with `core.autocrlf=false`. `DELIVERY_MANIFEST.json` pins all role paths.

All decisions remain `agent_reviewed`, not human-reviewed. Root decides whether
to merge either amendment; this task does not accept them on root's behalf.
