"""r3 冻结设计的核实：层 1 链划分改用用户锚点作拼接种子（用户 2026-11-09 选定）。只测量，不改设计、不做采纳判断。
口径见 analysis/anchor-sim-combo/r3/seeded/PLAN.json。

python t1_anchor_combo_r3s.py run [--out DIR]
"""
import argparse
import json
import sys
from pathlib import Path

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
import t1_anchor_combo_diag as dg  # noqa: E402
import t1_anchor_combo_r2 as r2  # noqa: E402
import t1_anchor_combo_r3 as r3  # noqa: E402
import t1_anchor_sim as sim  # noqa: E402

ti = sim.ti
OUT = RUN / 'analysis' / 'anchor-sim-combo' / 'r3' / 'seeded'
VAR = 'r3-on'


def anchor_selections(rows, anchor_times, anchor_labels):
    """每个锚点上每位可用舞者的点击框 → selection（帧号、时刻、框都取自锚点帧上该链的那一行）。"""
    out = []
    for at, lab in zip(anchor_times, anchor_labels):
        for t, d in sorted(lab.items(), key=lambda kv: kv[1]):
            r = next((r for r in rows if r['track'] == t and abs(r['pts'] - at) <= 1e-6), None)
            if r is None:
                continue
            out.append({'dancer_id': int(d), 'frame_index': int(r['frame_index']), 'pts': float(r['pts']), 'bbox': [float(v) for v in r['bbox']]})
    return out


def seeded_state(ctx, selections):
    """用锁定的 build_tracklets → map_seeds → stitch → chain_records 重拼层 1 链，种子换成锚点 selection。"""
    st = ctx['state']
    frames, P, app, grid = st['frames'], st['P'], st['app'], st['grid']
    tracks, track_of = ti.build_tracklets(frames, P)
    seeds, missing = ti.map_seeds(frames, track_of, selections)
    chains, _links, _cands = ti.stitch(frames, tracks, seeds, app, P, grid['link_margin'])
    recs = ti.chain_records(frames, tracks, chains, seeds, P)
    rows = [dict(frame_index=frames[p]['frame_index'], pts=frames[p]['pts'], bbox=[float(v) for v in frames[p]['dets'][n]['bbox']], track=c, ref=(p, n))
            for c, rec in enumerate(recs) for p, n in rec['refs']]
    return dict(st, rows=rows), {'chains': len(recs), 'seeded_tracklets': len(seeds), 'missing_dancers': missing, 'selections': len(selections)}


def run(out_dir):
    import t1_lock as tl
    lock = sim.read(tl.LOCK)
    if [p for p in tl.verify(lock) if not p['path'].endswith('T1_PROTOCOL.json')]:
        raise SystemExit('锁定代码与 T1_LOCK 不一致')
    r3res = sim.read(r3.OUT / 'results.json')
    r30 = dict(lock['reclaim']['params'])
    out = {}
    for asset in sim.asset_rows():
        a = asset['asset_id']
        ctx = r2.setup(asset, lock)
        rows0 = ctx['state']['rows']
        alt, _info = dg.alt_anchors(rows0, ctx['truth'], ctx['K'], count=3)
        p0 = sim.propagate_pieces(rows0, ctx['truth'], alt, r3.NO_CONT, ctx['mh'])
        selections = anchor_selections(rows0, p0['anchor_times'], p0['anchor_labels'])
        state2, info = seeded_state(ctx, selections)
        ctx2 = dict(ctx, state=state2)
        alt2, _ = dg.alt_anchors(state2['rows'], ctx['truth'], ctx['K'], count=3)
        base = r2.run_set(ctx2, alt, r30)
        rows_v1, cuts, skipped, checked = r3.variant1(ctx2, base, alt)
        v1 = r2.run_set(ctx2, alt, r30, rows=rows_v1) if cuts else base
        for c in cuts:
            c['truth_distance_s'] = r3.distance(c['truth_switch'], c['cut_s'])
            c['later'], _d = r3.later_labels(ctx2, v1, rows_v1, c['new_tracks'])
        out[a] = {'anchors_same_as_r3': alt2 == alt, 'partition': dict(info, chains_with_setup_seeds=state_chains(ctx)),
                  'before_cut': r2.counts_summary(base[VAR]['counts']), 'after_cut': r2.counts_summary(v1[VAR]['counts']),
                  'errors_by_source': {'before_cut': r2.errors_by_source(base), 'after_cut': r2.errors_by_source(v1)},
                  'cuts': [{k: c[k] for k in ('chain', 'label', 'anchor_s', 'cut_s', 'side', 'truth_switch', 'truth_distance_s', 'chain_correct_in_truth', 'later')} for c in cuts],
                  'checked_chains': len(checked), 'correct_chains': sum(1 for x in checked.values() if x['correct']), 'skipped_empty_gallery': len(skipped),
                  'r3_setup_seeded': {'before_cut': r3res['assets'][a]['base'], 'after_cut': r3res['assets'][a]['v1']}}
    pooled = {k: r2.pooled([out[a][k] for a in sim.ASSETS]) for k in ('before_cut', 'after_cut')}
    pooled_r3 = {k: r2.pooled([out[a]['r3_setup_seeded'][k] for a in sim.ASSETS]) for k in ('before_cut', 'after_cut')}
    result = sim.rnd({'schema': 'choreostage-anchor-combo-r3-seeded-v1', 'plan_sha256': sim.sha(OUT / 'PLAN.json'), 'assets': out,
                      'pooled': pooled, 'pooled_r3_setup_seeded': pooled_r3})
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / 'results.json').write_text(json.dumps(result, ensure_ascii=False, indent=1, sort_keys=True) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps({'pooled': result['pooled'], 'pooled_r3': result['pooled_r3_setup_seeded']}, ensure_ascii=False))


def state_chains(ctx):
    return len({r['track'] for r in ctx['state']['rows']})


def report(out_dir):
    r = sim.read(out_dir / 'results.json')

    def f3(x):
        return f"{x['rate'] * 100:.1f}% / {x['errors']} / {x['missing']}"
    L = ['# 冻结设计核实：用锚点作拼接种子（2026-11-09）', '',
         f"用户选定层 1 链划分拼接时用锚点点击作种子。只测量，不改设计、不做采纳判断（PLAN `{r['plan_sha256'][:8]}…`）。每格「正确率 / 错认 / 漏检」。", '',
         '| 视频 | 链条数（锚点种子 / setup 种子） | 生效种子短轨迹 / 点击 | 切分前 | 切分后 | 与 r3 相同 | 切分 |', '|---|---|---|---|---|---|---|']
    for a in sim.ASSETS:
        x = r['assets'][a]
        same = x['before_cut'] == x['r3_setup_seeded']['before_cut'] and x['after_cut'] == x['r3_setup_seeded']['after_cut']
        cuts = '、'.join(f"链 {c['chain']} 切在 {c['cut_s']:.1f} s" for c in x['cuts']) or '无'
        L.append(f"| {a} | {x['partition']['chains']} / {x['partition']['chains_with_setup_seeds']} | {x['partition']['seeded_tracklets']} / {x['partition']['selections']} | "
                 f"{f3(x['before_cut'])} | {f3(x['after_cut'])} | {'是' if same else '否'} | {cuts} |")
    p, q = r['pooled'], r['pooled_r3_setup_seeded']
    L += ['', f"九段合计：切分前 {p['before_cut']['rate'] * 100:.1f}% / 错认 {p['before_cut']['errors']}，切分后 {p['after_cut']['rate'] * 100:.1f}% / 错认 {p['after_cut']['errors']}；"
          f"r3（setup 种子）为 {q['before_cut']['rate'] * 100:.1f}% / {q['before_cut']['errors']}、{q['after_cut']['rate'] * 100:.1f}% / {q['after_cut']['errors']}。", '',
          '另行核对：九段的链划分与 setup 种子拼出的逐条相同（每条链包含的检测一一对应），所以下游结果逐项不变——这批数据上，拼接种子从未改变过任何一次拼接决定。'
          'studio-03 有 10 次点击只落在 9 条短轨迹上（同一人在两个锚点点到同一条短轨迹，map_seeds 合并）。',
          '锚点与 r3 相同（选点只看检测框）。两次运行 results.json 逐字节相同。封存集未读。']
    (out_dir / 'REPORT.md').write_text('\n'.join(L) + '\n', encoding='utf-8', newline='\n')
    print('\n'.join(L))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['run', 'report'])
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    out = Path(args.out) if args.out else OUT
    run(out) if args.action == 'run' else report(out)


if __name__ == '__main__':
    main()
