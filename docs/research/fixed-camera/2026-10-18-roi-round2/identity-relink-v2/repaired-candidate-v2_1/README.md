# Offline identity v2.1: executed, quality gate failed

This is the single final numeric-cache candidate. The parent directory retains
the failed first-frame-only setup attempt and its two completed studio-05 runs.
They are not overwritten or substituted for the four final-candidate runs here.

## Authoritative entry points

- Candidate freeze SHA-256: `bcfb4201cec40b635a197516bb0000aa5c9dcc26c64110817da098a916e56e13`.
- [Strict tier freeze](C:/Users/zhou_/.codex/visualizations/2026/10/12/01a13127-bf86-73d3-bbe8-e1f3e44c61db/identity-relink-v2-20261018/repaired-candidate-v2_1/STRICT_TIER_FREEZE.json).
- [Consolidated report](C:/Users/zhou_/.codex/visualizations/2026/10/12/01a13127-bf86-73d3-bbe8-e1f3e44c61db/identity-relink-v2-20261018/repaired-candidate-v2_1/FINAL_REPORT.json).
- [Supplemental metrics](C:/Users/zhou_/.codex/visualizations/2026/10/12/01a13127-bf86-73d3-bbe8-e1f3e44c61db/identity-relink-v2-20261018/repaired-candidate-v2_1/SUPPLEMENTAL_METRICS.json).
- [Four-role index](C:/Users/zhou_/.codex/visualizations/2026/10/12/01a13127-bf86-73d3-bbe8-e1f3e44c61db/identity-relink-v2-20261018/repaired-candidate-v2_1/ROLES.json).

## Important acceptance boundaries

The original mixed merged events retain their complete raw maps, but their spans
can contain optional-only samples. Do NOT count those mixed spans as mandatory
coverage. Use the `*.raw.strict-tiered.json` and
`*.union.raw.strict-tiered.json` artifacts pinned by STRICT_TIER_FREEZE instead:
the raw tiers are split before separate event merging. Optional-only samples
cannot bridge mandatory spans or pass the mandatory-only missed-switch gate.

The original v1 global min-marginal warnings are preserved as a complete
independent legacy shadow. The new prefix-beam .10 quantity is an additional
diagnostic, not an equivalent replacement for the global .10 condition. The
legacy/new/union burdens remain separate; new counts are not directly comparable
to the historical 480-item figure. All raw events have reverse indexes and no
event exceeds three seconds. No whole-video collapse is used to hide burden.

## Observed historical reference only

| Video/ROI | IDF1 | IDSW | Frag | New all-signal misses | New mandatory misses | Union all misses | Union mandatory misses |
|---|---:|---:|---:|---:|---:|---:|---:|
| 05 off | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| 05 on | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| 10 off | .958944461491255 | 71 | 106 | 15 | 34 | 0 | 1 |
| 10 on | .9688555808096321 | 63 | 101 | 15 | 31 | 0 | 1 |

Continuation and alarm-reduction acceptance are NOT met. ROI-off regressed from
historical v1 (.9628494359980383 / 69 / 105). Legacy-shadow union makes all-signal
misses zero while covering almost the entire clip; this cannot hide the remaining
mandatory-only miss. No parameters were changed after these historical scores.
The old studio-10 truth remains historical v1 mixed-authority truth, not formal
v2 truth. No agent_reviewed label was promoted to human.

## Gallery and method limitations

Studio-05 gallery sizes are 1/6/4/1 for IDs 1-4 in both ROI modes: IDs 1 and 4
still lack diverse samples. Studio-10 has six samples per ID, but appearance
clusters are not verified front/back/side views or human-verified identities.
Independent RAM visual checks remain pending. The method is a bounded full-K
one-to-one sequence beam with last-observed PTS/bbox history, not an exact global
optimum and not forward/backward BoT-SORT. No new embeddings, media decoding,
sealed/excluded/camera-check data, studio-06 allocation, or product integration.

Detection recall is cached pre-ROI detector recall, not tracking recall:
05=1 and 10=.991487291742673. Independent non-target labels are absent, so
non-target substitutions are UNKNOWN rather than zero.

## Independent transaction

The identical synthetic gap input produced BASELINE predictions=2, MODIFIED=1,
ROLLBACK=2; each exit0, states=3. ROLLBACK.sh restored pristine bytes on a separate
copy, hash `1074ddc76745f3beb76ffbf7deeba2d48810e139b7f3537f0fa4dfdb1e4f0e66`.
The patch reconstructed exact modified bytes. All four roles were reopened.
The initial Git Bash sandbox named-object failure remains recorded; the bounded
rollback/patch retry succeeded after tool-managed approval. Main sources,
CURRENT, old frozen artifacts and the parent's four roles were not modified.

This directory exists in STAGE only. No main-BASE directory was created by this
executor; the parent task owns publication and CURRENT updates.
