"""锁定行（t1_locked_eval.py 在开发集重算的结果）与 v6 的行逐格比较：确认冻结的代码就是出 506 的那份。

比较对象：v6 的 r30 行（1280 osnet-t60-ax-l60 · t1-d0.75-r30 · δ 全 0 · τh 0.3，v6 排第 2）与 v6 第 1 名 r15 行；
行 2、行 3 与 v5 的点（二次认领关闭）逐项比较。输出 analysis/lock/dev_recheck.json。

python t1_lock_devcheck.py
"""
import json
import sys
from pathlib import Path

RUN = Path(__file__).resolve().parent
sys.path.insert(0, str(RUN))
OUT = RUN / 'analysis' / 'lock'


def main():
    import t1_grading as gr
    import t1_grading_v5 as g5
    import t1_grading_v6 as g6
    ev = json.loads((OUT / 'locked_eval_development.json').read_text(encoding='utf-8'))
    plan, protocol = gr.load_inputs()
    assets = {a['asset_id']: a for a in plan['assets']}
    results = {}
    for a in protocol['split']['development']:
        results.update(json.loads((RUN / 'analysis' / 'v6' / 'replay' / f'{a}.json').read_text(encoding='utf-8')))
    v5_points = {(p['asset'], p['size'], p['grid'], p['variant'], g5.tval(p['t_high'])): p
                 for p in json.loads((RUN / 'analysis' / 'v5' / 'points_v5.json').read_text(encoding='utf-8'))}
    out = {'row1_vs_v6_r30': {}, 'row1_vs_v6_r15_top': {}, 'row2_vs_v5_off': {}, 'row3_vs_v5_off': {}}
    for r in ev['results']:
        a = r['asset']
        if r['row'] == 1:
            k = g6.Key6(assets[a], 1280, 'osnet-t60-ax-l60', results)
            for label, variant in (('row1_vs_v6_r30', 't1-d0.75-r30|d1-0_d3-0'), ('row1_vs_v6_r15_top', 't1-d0.75-r15|d1-0_d3-0')):
                _c, shown = k.shown(variant, 0.3)
                ref = {f'{pts}|{d}': oc for (pts, d), (oc, _f) in g5.outcomes(k.scorer.score(shown, [])).items()}
                diff = sorted(c for c in ref if ref[c] != r['cells'].get(c))
                out[label][a] = {'cells': len(ref), 'same_cell_set': set(ref) == set(r['cells']), 'differ': len(diff),
                                 'differ_cells': [{'cell': c, 'v6': ref[c], 'locked': r['cells'].get(c)} for c in diff]}
        else:
            cfg = (1280, 'osnet-t60-ax-l60', 0.3) if r['row'] == 2 else (1280, 'osnet-t60-a30-l30', 0.0)
            old = v5_points[(a, cfg[0], cfg[1], 'off', cfg[2])]
            keys = ('correct', 'identity_errors', 'errors', 'missing', 'overlap', 'phantom')
            out[f"row{r['row']}_vs_v5_off"][a] = {'equal': all(old[m] == r[m] for m in keys), 'locked': {m: r[m] for m in keys}, 'v5': {m: old[m] for m in keys}}
    out['summary'] = {
        'row1_vs_v6_r30_differ': sum(v['differ'] for v in out['row1_vs_v6_r30'].values()),
        'row1_vs_v6_r15_top_differ': sum(v['differ'] for v in out['row1_vs_v6_r15_top'].values()),
        'row2_equal_videos': sum(v['equal'] for v in out['row2_vs_v5_off'].values()),
        'row3_equal_videos': sum(v['equal'] for v in out['row3_vs_v5_off'].values()),
        'deterministic_runs': sum(1 for r in ev['results'] if r['deterministic']), 'runs': len(ev['results']),
        'row1_totals': {m: sum(r[m] for r in ev['results'] if r['row'] == 1) for m in ('correct', 'errors', 'missing', 'overlap', 'scored_cells')}}
    (OUT / 'dev_recheck.json').write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps(out['summary'], ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
