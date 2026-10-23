# ROI-on / historical ROI-off: legacy metric control comparison

48/48 ROI-on configurations were actually scored, each with a separate
command_execution event. The 48 corresponding original off scores were reused,
not claimed as newly executed. A separate transaction adds one duplicate 05
score solely to demonstrate old refusal / modified acceptance / rollback.

Outputs: studio-05.roi-on-off-24.csv/json and studio-10.roi-on-off-24.csv/json;
each contains 24 one-to-one resolution/Hz/tracker pairs without averaging.
PAIRED_COMPARISON_INDEX.json pins all four exports. FINAL_REPORT.json verifies
producers, original inputs, all 48 score events, CSV/JSON rows and four roles.

Protocol: unmodified old formal_metrics.py, IoU=.5, exact source timestamps,
unchanged old freeze_review_signals.py. All 96 on/off signal files froze before
these scores read truth. Each recreated off signal hash equals the original
historical off signal hash. This is NOT the new contextual .3/v2 protocol.

studio-05 uses frozen truth b37e194fed434e7b5c473151c2855128a3a178de2343b2d64661653fd96a3617.
studio-10 uses only historical v1 truth
845faf66c72b0308ca613f2424c59790e2ca407ac6c68002706ecfd150973d3e;
every 10 row is HISTORICAL_REFERENCE_NOT_V2. No agent_reviewed label was promoted.

ROI-on prediction bytes/contracts retain roi=on and their original ROI lineage.
The image-edge equivalence certificate authorizes reuse by identical causal
tracker inputs; there was no new image-edge detection/tracking run. Same source,
setup and schedule hashes are checked for every on/off pair. No new prediction,
detector, OSNet, camera-check, studio06 assignment or sealed-media operation.

Metrics include IDF1/IDSW/Frag; each identity's longest correct continuous span
and sampled frames; recall with small/medium/large strata; unflagged switches;
review item count, per-minute bins/rate and endpoint-union coverage; tracker and
evaluation timing plus separately labelled shared detector/appearance timing.
Missing independent mirror/non-target truth is UNAVAILABLE, never zero.

Original scorer ROI-on refusal is preserved as RED exit1. Certified on identity
validation passes 7 regressions. The independent transaction uses identical
prediction/arguments: BASELINE rejects exit1, MODIFIED scores roi=on exit0,
ROLLBACK restores refusal exit1 and the original scorer hash. Patch exact-byte
reconstruction and executable rollback were actually verified.

All changes are confined to this STAGE directory. The old scorer/locks,
predictions, truth, earlier v2.1 final artifacts, main CURRENT and norms remain
unchanged. No parameters were tuned from these scores. Results are control
comparisons, not tracker acceptance or product/iPhone evidence.
