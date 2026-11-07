"""T1 评分与汇总：每个配置 × 每段开发视频，按冻结稀疏真值打分，再按「最差视频」选配置。

- 预测取 predictions[key].json 的 predictions + unseeded_predictions（未带编号的轨迹按 dancer_id=null 进入评分，
  见 PLAN.unseeded_rows_policy）；复核信号取 signals[key].json（inference-only，冻结于读真值之前）。
- studio-05 / studio-10 的预测与信号来自 formal-baseline-20261017（PLAN.assets[].reuse）。
- studio-05 的稀疏真值由逐帧冻结真值在评分时派生（sparse_metrics.derive_sparse_from_dense）。
- 时长按 schedule 首末 pts 计，与复核信号冻结件的口径一致。

python t1_score.py [--only key1,key2]   -> scores/<key>.json、MATRIX.json、REPORT.md
"""
import argparse
import hashlib
import json
import sys
import time
from pathlib import Path

ROOT = Path(r'C:\Users\zhou_\Documents\Visualizing Dance Choreography')
BASE = ROOT / '.tmp-tests' / 'research' / '2026-10-13-fixed-camera-tracking'
RUN = BASE / 't1-matrix-20261104'
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
sys.path.insert(0, str(FC))
import sparse_metrics as sm  # noqa: E402


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def write(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8', newline='\n')


def load_truth(asset):
    if asset['truth_kind'].startswith('dense'):
        dense = read(asset['truth_path'])
        dense['image_size'] = asset['image_size']
        truth = sm.derive_sparse_from_dense(dense)
        truth['source_sha256'] = dense.get('source_sha256') or asset['source_sha256']
        return truth
    return read(asset['truth_path'])


def signals_to_review(payload):
    return [{'pts_start': s['start_pts'], 'pts_end': s['end_pts'], 'dancers': list(s['dancer_ids']),
             'track_ids': [str(t) for t in s['track_ids']], 'reason': '+'.join(s['reasons'])} for s in payload['signals']]


def artefact_dirs(asset):
    reuse = asset.get('reuse')
    if reuse:
        return Path(reuse['predictions_dir']), Path(reuse['signals_dir'])
    return RUN / 'predictions', RUN / 'signals'


def score_one(asset, truth, size, hz, tracker):
    key = f"{asset['asset_id']}-{size}-{hz}-{tracker}-roi-off"
    pred_dir, sig_dir = artefact_dirs(asset)
    pred_path, sig_path = pred_dir / f'{key}.json', sig_dir / f'{key}.json'
    if not pred_path.exists() or not sig_path.exists():
        return key, None
    pred, sig = read(pred_path), read(sig_path)
    if sig['input_sha256']['predictions'] != digest(pred_path):
        raise ValueError(f'{key}: signals were frozen from a different prediction file')
    if sig['input_sha256']['setup'] != asset['setup_sha256'] or sig['input_sha256']['schedule'] != asset['schedule_sha256']:
        raise ValueError(f'{key}: signals setup/schedule differ from PLAN')
    schedule = read(asset['schedule_path'])['frames']
    duration = float(schedule[-1]['pts'] - schedule[0]['pts'])
    rows = pred['predictions'] + pred['unseeded_predictions']
    prediction = sm.convert_row_predictions(rows, asset['image_size'], signals_to_review(sig))
    result = sm.score(truth, prediction, asset['image_size'], duration_pts=duration)
    result.update({
        'key': key, 'asset_id': asset['asset_id'], 'partition': asset['partition'],
        'config': {'resolution': size, 'detection_hz': hz, 'tracker': tracker, 'roi': 'off'},
        'inputs': {'predictions': str(pred_path), 'predictions_sha256': digest(pred_path),
                   'signals': str(sig_path), 'signals_sha256': digest(sig_path),
                   'truth': asset['truth_path'], 'truth_sha256': asset['truth_sha256'], 'truth_kind': asset['truth_kind']},
        'tracker_contract_sha256': hashlib.sha256(json.dumps(pred['contract'], sort_keys=True).encode()).hexdigest(),
        'seed_mapping': pred.get('seed_mapping'), 'missing_setup_ids': pred.get('missing_setup_ids'),
        'frozen_signal_summary': sig['summary'],
        'prediction_rows': {'seeded': len(pred['predictions']), 'unseeded': len(pred['unseeded_predictions'])},
        'scored_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
    })
    write(RUN / 'scores' / f'{key}.json', result)
    return key, result


def budget_ok(result, budget):
    metrics = result['metrics']
    average_ok = metrics['review_items_per_minute'] <= budget['average_items_per_minute_max']
    if metrics['duration_seconds'] < 60:  # 协议：视频短于 60 秒只考核全片平均率
        return average_ok
    return average_ok and metrics['max_review_items_in_60s'] <= budget['any_60s_window_items_max']


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--only', default=None)
    args = parser.parse_args()
    plan = read(RUN / 'PLAN.json')
    if digest(plan['scorer']) != plan['scorer_sha256']:
        raise ValueError('sparse_metrics.py changed since PLAN was frozen')
    truths = {}
    for asset in plan['assets']:
        if digest(asset['truth_path']) != asset['truth_sha256']:
            raise ValueError('frozen truth changed: ' + asset['asset_id'])
        truths[asset['asset_id']] = load_truth(asset)
    only = set(args.only.split(',')) if args.only else None
    configs, scored, missing = [], {}, []
    for size in plan['resolutions']:
        for hz in plan['detection_hz']:
            for tracker in plan['trackers']:
                config = f'{size}-{hz}-{tracker}-roi-off'
                configs.append(config)
                for asset in plan['assets']:
                    key = f"{asset['asset_id']}-{config}"
                    if only and key not in only:
                        continue
                    key, result = score_one(asset, truths[asset['asset_id']], size, hz, tracker)
                    if result is None:
                        missing.append(key)
                    else:
                        scored[key] = result
    dev = [a['asset_id'] for a in plan['assets'] if a['partition'] == 'development']
    report_only = [a['asset_id'] for a in plan['assets'] if a['partition'] != 'development']
    budget = plan['review_budget']
    table = []
    for config in configs:
        rows = {a: scored.get(f'{a}-{config}') for a in dev + report_only}
        complete = all(rows[a] is not None for a in dev)
        entry = {'config': config, 'complete_on_development_split': complete,
                 'videos': {a: (None if r is None else {
                     'unflagged_identity_errors': r['metrics']['unflagged_identity_errors'],
                     'identity_error_checkpoints': r['metrics']['identity_error_checkpoints'],
                     'missing_checkpoints': r['metrics']['missing_checkpoints'],
                     'missing_with_unnumbered_box_checkpoints': r['metrics'].get('missing_with_unnumbered_box_checkpoints'),
                     'review_coverage_fraction': round(r['frozen_signal_summary']['review_union_span_seconds'] / max(r['frozen_signal_summary']['schedule_span_seconds'], 1e-9), 4),
                     'phantom_checkpoints': r['metrics']['phantom_checkpoints'],
                     'correct_checkpoints': r['metrics']['correct_checkpoints'],
                     'review_items_per_minute': r['metrics']['review_items_per_minute'],
                     'max_review_items_in_60s': r['metrics']['max_review_items_in_60s'],
                     'budget_ok': budget_ok(r, budget),
                     'missing_setup_ids': r['missing_setup_ids']}) for a, r in rows.items()}}
        if complete:
            aggregate = sm.aggregate([rows[a] for a in dev])
            entry['worst_video'] = aggregate['worst_video']
            worst = rows[aggregate['worst_video']['source_id']]['metrics']
            entry['worst_identity_error_checkpoints'] = worst['identity_error_checkpoints']
            entry['development_budget_ok'] = all(budget_ok(rows[a], budget) for a in dev)
            entry['development_failure_cases'] = aggregate['failure_cases']
            entry['sum_unflagged_dev'] = sum(rows[a]['metrics']['unflagged_identity_errors'] for a in dev)
            entry['max_review_items_per_minute_dev'] = max(rows[a]['metrics']['review_items_per_minute'] for a in dev)
            entry['max_review_coverage_dev'] = max(entry['videos'][a]['review_coverage_fraction'] for a in dev)
        table.append(entry)
    ranked = sorted([e for e in table if e['complete_on_development_split']],
                    key=lambda e: (e['worst_video']['unflagged_identity_errors'], e['worst_identity_error_checkpoints'],
                                   e['sum_unflagged_dev'], e['max_review_items_per_minute_dev']))
    matrix = {'schema': 'choreostage-t1-matrix-v1', 'scored_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
              'selection_rule': plan['selection_rule'], 'review_budget': budget,
              'development_split': dev, 'report_only': report_only,
              'configs_scored_on_full_development_split': len(ranked), 'configs_total': len(configs),
              'missing_artefacts': missing, 'ranking': [e['config'] for e in ranked], 'table': table}
    write(RUN / 'MATRIX.json', matrix)
    write_report(plan, matrix, ranked, scored)
    print(json.dumps({'scored': len(scored), 'missing': len(missing), 'ranked_configs': len(ranked),
                      'top': [(e['config'], e['worst_video'], e['development_budget_ok']) for e in ranked[:5]]}, ensure_ascii=False, indent=1))


def write_report(plan, matrix, ranked, scored):
    dev, report_only = matrix['development_split'], matrix['report_only']
    lines = ['# T1 配置矩阵（ROI-off，2026-11-04）', '',
             f"评分时间 {matrix['scored_at']}；已在完整开发集上评分的配置 {matrix['configs_scored_on_full_development_split']} / {matrix['configs_total']}；缺失产物 {len(matrix['missing_artefacts'])}。",
             '选配置规则：开发集最差视频的 `unflagged_identity_errors`（次序：identity_error_checkpoints、开发集未提示错认总数、最高复核项/分钟）。',
             f"复核预算（硬门槛）：平均 ≤ {plan['review_budget']['average_items_per_minute_max']} 项/分钟，任一 60 s ≤ {plan['review_budget']['any_60s_window_items_max']} 项（短于 60 s 只看平均）。", '',
             '| 排名 | 配置 | 最差视频 | 最差视频未提示错认 | 最差视频错认检查点 | 开发集未提示错认合计 | 开发集最高复核项/分钟 | 开发集最高复核覆盖 | 预算 | ' + ' | '.join(dev + report_only) + ' |',
             '| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ' + ' | '.join('---' for _ in dev + report_only) + ' |']
    for i, e in enumerate(ranked, 1):
        cells = []
        for a in dev + report_only:
            v = e['videos'].get(a)
            cells.append('—' if v is None else f"{v['unflagged_identity_errors']}/{v['identity_error_checkpoints']}/{v['missing_checkpoints']}({v['missing_with_unnumbered_box_checkpoints']}) {v['review_items_per_minute']:.1f}/min {100 * v['review_coverage_fraction']:.0f}%")
        lines.append(f"| {i} | {e['config']} | {e['worst_video']['source_id']} | {e['worst_video']['unflagged_identity_errors']} | {e['worst_identity_error_checkpoints']} | {e['sum_unflagged_dev']} | {e['max_review_items_per_minute_dev']:.2f} | {100 * e['max_review_coverage_dev']:.0f}% | {'通过' if e['development_budget_ok'] else '超预算'} | " + ' | '.join(cells) + ' |')
    lines += ['', '每格：未提示错认 / 错认检查点 / 漏检检查点（其中被无编号框盖住的） 复核项每分钟 复核覆盖时长占比。studio-08 为 developmentLowResolution，只报告不参与选配置。',
              '「复核覆盖」= 复核信号合并后覆盖的时长 / 采样时长；协议预算只按项数计，这一列只报告不参与排名。', '']
    if ranked:
        best = ranked[0]
        lines += [f"## 最优配置 {best['config']} 的失败案例（开发集）", '']
        cases = best['development_failure_cases']
        if not cases:
            lines.append('无未提示错认。')
        for case in cases[:60]:
            lines.append(f"- {case['source_id']} {case['pts']} s：{case['dancer_id']} 号被记为 {case['wrong_dancer_id']}（{case['kind']}）")
        if len(cases) > 60:
            lines.append(f'- …共 {len(cases)} 条，见 MATRIX.json')
    lines += ['', '## 口径与限制', '',
              '- 判定按点归属（sparse_metrics 模块说明）；未带编号的轨迹按 dancer_id=null 参与评分，只被它盖住真值点记 missing（用户 2026-11-04 决定「按漏检算」，另计 missing_with_unnumbered_box）。',
              '- 复核信号为推理期冻结件（overlap / long_missing 等规则），appearance_disagreement、forward_backward_consistency 未实现。',
              '- ROI-on 未跑：只有 studio-05/10 有用户画的舞台多边形。',
              '- studio-06/08/case1/case3 的 setup 选框由冻结稀疏真值 + 候选包检测框推导（controls/*-setup.derivation.json），studio-05/10 沿用用户 setup。',
              '- 真值为 mixed-authority（人工 / 代理看图 + 用户复看），见 GROUND_TRUTH_REGISTRY.json 各条 authority。',
              '- 验证集 studio-01/03/11 与封存集未读；配置锁定前不得读取。']
    (RUN / 'REPORT.md').write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')


if __name__ == '__main__':
    main()
