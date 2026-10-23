# Offline identity relink v2 - frozen-design implementation plan

Scope: studio-05 and studio-10 numeric 1280/10 Hz caches only, ROI off/on.
Never open media, sealed/excluded/camera-check inputs, or studio-06 allocation.
Never modify main sources, CURRENT, old predictions/signals, or truth.

1. Reproduce v1 defects with behavioral tests: single-template gallery, gap
   history/teleport, ROI ordering, cross-reason event merge, reverse mapping,
   independent mandatory/all coverage, and input-read isolation.
2. Implement one candidate: high-quality isolated samples sourced from an
   inference-only bootstrap; farthest-first appearance diversity; setup seed
   retained. Clusters are appearance clusters, NOT verified body views.
3. Sequence beam retains each ID's last observed bbox and PTS across missing
   samples. Murty/Hungarian generates full-K one-to-one alternatives; beam
   backtracking uses the full sequence, not adjacent-frame greedy relabeling.
   Run independently forward and reverse for disagreement warnings. This is
   not forward/backward BoT-SORT and not an exact unconstrained global optimum.
4. Preserve old raw warning rules and thresholds (.3 overlap, >1 s missing,
   .55 setup-appearance, .10 ambiguity), including missing/duplicate/separation.
   Merge exact involved-ID sets at equal/contiguous sampled PTS, at most 3 s;
   preserve all raw IDs and reverse maps. Mandatory: all reasons except
   isolated missing_identity_output and ambiguous_global_path_margin_below_0.10.
   Optional never counts toward mandatory coverage acceptance. Freeze before GT.
   Additional prefix-beam ambiguity is optional and never replaces the old
   exact global diagnostic: full legacy raw shadow and legacy/new/union burdens
   remain independently visible. No comparison of prefix-only counts to 480.
5. Freeze config, all runners and numeric inputs; execute four new inference
   commands with research-command.mjs. Write predictions, galleries, raw,
   legacy-merged, new-merged, tiered signals, audit, hashes and coverage.
6. Only after all four outputs freeze, optionally compare historical 05/10
   truth. The studio-10 historical v1 truth is NOT new v2 formal acceptance.
7. Produce independent four-role transaction, execute baseline/modified/
   rollback smoke commands on identical fixture; restore hash and reopen roles.

Ruling: isolated STAGE artifacts are the approved workspace, no new Git
worktree or commit. Main development HTML remains unchanged as explicitly
instructed; this ledger is supplemental evidence, not product acceptance.

Acceptance: real command events, four frozen runs or a truthful executable
checkpoint; no GT-driven tuning, no hidden raw-trigger deletion, no claim of
15-person/device/generalization acceptance. User visual gallery check pending.

Ruling: first attempt rejected valid studio-10 middle setup (frame159/5.3s),
exit1 observed without GT. Preserve its two completed 05 runs and all events.
This repaired directory is the sole final candidate, not a GT-tuned variant;
re-run all four combinations under its final runner/input freeze.
