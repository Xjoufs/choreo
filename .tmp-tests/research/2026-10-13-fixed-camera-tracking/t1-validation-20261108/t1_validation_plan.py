"""验证集评分前的两步：冻结登记真值、写 VALIDATION_PLAN.json（t1_locked_eval.py --split validation 的输入）。

register  把用户导出的冻结件（仓库根 <asset>.identity-truth.sparse.json）移到 tools/research/fixed-camera/ground-truth/，
          在 GROUND_TRUTH_REGISTRY.json 的 formalTruth 加 3 条 FROZEN_2026-11-08（格式同 T1-3 的 case1 / case3）。
          登记前核对：已冻结、导出闸门无缺项、源哈希与 K 与锁定补充一致、前缀与 setup 快照 0 差异。
plan      写 t1-matrix-20261104/analysis/lock/VALIDATION_PLAN.json：真值、setup、评估帧表、特征（经 reuse.features_dir）、
          颜色的路径与哈希；逐项与登记表、锁定补充、VALIDATION_PREP.json 核对，不一致就拒绝。拒绝覆盖已有文件。
本脚本不评分，也不读任何身份或跟踪输出。

python t1_validation_plan.py register
python t1_validation_plan.py plan
"""
import argparse
import json
import sys
import time
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import t1_validation_setup as vs  # noqa: E402

tl, sa, ROOT, ASSETS = vs.tl, vs.sa, vs.ROOT, vs.ASSETS
GT = ROOT / 'tools' / 'research' / 'fixed-camera' / 'ground-truth'
REGISTRY = GT / 'GROUND_TRUTH_REGISTRY.json'
PLAN_OUT = vs.MATRIX / 'analysis' / 'lock' / 'VALIDATION_PLAN.json'
STATUS = 'FROZEN_2026-11-08'


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def check_truth(asset, truth, supplement):
    s = supplement['assets'][asset]
    problems = []
    if truth.get('review_status') != 'frozen':
        problems.append('未冻结')
    problems += sa.export_gate(truth)
    if truth['source_sha256'] != s['source_sha256'] or int(truth['K']) != s['K'] or truth['source_id'] != asset:
        problems.append('源哈希 / K / 编号与锁定补充不一致')
    diffs = vs.prefix_differences(read(ROOT / s['truth_prefix']['path']), truth)
    if diffs:
        problems.append(f'前缀与 setup 快照不一致：{diffs[:3]}')
    if problems:
        raise SystemExit(f'{asset} 不能登记：{problems}')


def register():
    supplement = read(vs.SUPPLEMENT)
    registry = read(REGISTRY)
    raw = REGISTRY.read_bytes()
    if (json.dumps(registry, ensure_ascii=False, indent=2) + '\n').encode('utf-8') != raw:
        raise SystemExit('登记表格式与 indent=2 往返不一致，拒绝改写')
    entries = {}
    for asset in ASSETS:
        if asset in registry['formalTruth']:
            raise SystemExit(f'登记表已有 {asset}')
        source, target = ROOT / f'{asset}.identity-truth.sparse.json', GT / f'{asset}.identity-truth.sparse.json'
        if target.exists() or not source.exists():
            raise SystemExit(f'{asset}：目标已存在或冻结件不存在')
        data = source.read_bytes()
        if b'\r\n' in data:
            raise SystemExit(f'{asset} 冻结件含 CRLF')
        truth = json.loads(data)
        check_truth(asset, truth, supplement)
        prov = truth.get('provenance', {})
        states = Counter(e['state'] for r in truth['checkpoints'] for e in r['dancers'].values())
        entries[asset] = {
            'schema': truth['schema'], 'asset_id': asset, 'status': STATUS, 'frozen_at': prov.get('frozen_at'),
            'path': str(target), 'sha256': tl.file_hashes(source)['sha256'], 'source_id': truth['source_id'],
            'source_sha256': truth['source_sha256'], 'image_size': truth['image_size'],
            'bundle_path': prov.get('bundle_path'), 'bundle_sha256': prov.get('bundle_sha256'),
            'expected_k': int(truth['K']), 'detection_hz': truth.get('detection_hz'), 'video_fps': truth.get('video_fps'),
            'checkpoint_interval_seconds': truth.get('checkpoint_interval_seconds'), 'setup_pts': truth.get('setup_pts'),
            'formal_start_pts': truth.get('formal_start_pts'), 'grid_origin': 'setup_pts',
            'checkpoints': len(truth['checkpoints']), 'completed_identity_states': sum(states.values()),
            'visibility_counts': {k: states.get(k, 0) for k in sa.STATES},
            'events': len(truth.get('events') or []), 'non_targets': len(truth.get('non_targets') or []),
            'draft_created_at': prov.get('created_at'), 'previous_draft_archived_to': prov.get('previous_draft_archived_to'),
            'annotation_tool': 'sparse_annotate.py', 'authority': 'human: user annotated every cell in sparse_annotate.py (2026-11-08)',
            'frozen_export_by': 'user',
            'note': (f'T1 验证集稀疏身份真值（split = validation）：用户 2026-11-08 在 sparse_annotate.py 标注并导出，代理未补标、未改动。'
                     f'setup 种子取自本真值的前缀检查点 {supplement["assets"][asset]["prefix_checkpoint_pts"]}（锁定补充 9ec38583），'
                     '登记前核对前缀与 setup 快照 0 差异。SUITE_POLICY.json 的标注状态仍为 HOLD：该文件在 T1_LOCK 清单内，未改。'
                     f'状态用日期戳表示「已冻结、尚未跑过 T1 评分」。库内 blob 为 LF，sha256 按 LF 字节计。 '
                     f'仓库相对路径：tools/research/fixed-camera/ground-truth/{asset}.identity-truth.sparse.json'),
            'line_endings': 'LF'}
    for asset in ASSETS:
        source, target = ROOT / f'{asset}.identity-truth.sparse.json', GT / f'{asset}.identity-truth.sparse.json'
        source.replace(target)
        if tl.file_hashes(target)['sha256'] != entries[asset]['sha256']:
            raise SystemExit(f'{asset} 移动后哈希变化')
        registry['formalTruth'][asset] = entries[asset]
    REGISTRY.write_bytes((json.dumps(registry, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    print(json.dumps({a: {'sha256': e['sha256'], 'checkpoints': e['checkpoints'], 'K': e['expected_k']} for a, e in entries.items()}, ensure_ascii=False))


def plan():
    if PLAN_OUT.exists():
        raise SystemExit(f'{PLAN_OUT} 已存在，拒绝覆盖')
    lock = read(tl.LOCK)
    if tl.verify(lock):
        raise SystemExit('锁定代码与 T1_LOCK 不一致')
    supplement, registry = read(vs.SUPPLEMENT), read(REGISTRY)['formalTruth']
    prep = vs.load_prep()
    assets = []
    for asset in ASSETS:
        s, rec, files = supplement['assets'][asset], registry[asset], prep['assets'][asset]['files']
        truth_path = Path(rec['path'])
        if tl.file_hashes(truth_path)['sha256'] != rec['sha256']:
            raise SystemExit(f'{asset} 真值哈希与登记表不一致')
        check_truth(asset, read(truth_path), supplement)
        setup = ROOT / s['setup']['path']
        if tl.file_hashes(setup)['sha256'] != s['setup']['sha256']:
            raise SystemExit(f'{asset} setup 与锁定补充不一致')
        for key in ('schedule', 'features_1280', 'colour_1280'):
            if vs.tl.file_hashes(files[key]['path'])['sha256'] != files[key]['sha256']:
                raise SystemExit(f'{asset} {key} 与 VALIDATION_PREP.json 不一致')
        if Path(files['colour_1280']['path']) != vs.MATRIX / 'colour' / f'{asset}-1280.npz':
            raise SystemExit(f'{asset} 颜色描述子不在锁定代码读取的位置')
        assets.append({
            'asset_id': asset, 'partition': 'validation', 'truth_path': str(truth_path), 'truth_sha256': rec['sha256'],
            'truth_kind': 'sparse-identity-truth-v1', 'truth_registry_key': asset, 'source_sha256': rec['source_sha256'],
            'image_size': rec['image_size'], 'K': rec['expected_k'],
            'setup_path': str(setup), 'setup_sha256': s['setup']['sha256'],
            'schedule_path': files['schedule']['path'], 'schedule_sha256': files['schedule']['sha256'],
            'features_path': files['features_1280']['path'], 'features_sha256': files['features_1280']['sha256'],
            'colour_path': files['colour_1280']['path'], 'colour_sha256': files['colour_1280']['sha256'],
            'reuse': {'features_dir': str(Path(files['features_1280']['path']).parent),
                      'note': 'load_t1_cache 原有机制：特征从验证目录读取；颜色读锁定位置 t1-matrix-20261104/colour/'}})
    out = {'schema': 'choreostage-t1-validation-plan-v1', 'status': 'INPUTS_FROZEN', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
           'lock_commit': lock['lock_commit'], 'lock_sha256': tl.file_hashes(tl.LOCK)['sha256'],
           'supplement_sha256': tl.file_hashes(vs.SUPPLEMENT)['sha256'], 'registry_sha256': tl.file_hashes(REGISTRY)['sha256'],
           'note': '验证集三段的评分输入；只供 t1_locked_eval.py --split validation 跑事先声明的三行，结果不得用于再次选择。',
           'assets': assets}
    vs.t1_setup.save_new(PLAN_OUT, out)
    print(f'已写 {vs.rel(PLAN_OUT)}：{tl.file_hashes(PLAN_OUT)["sha256"]}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['register', 'plan'])
    args = ap.parse_args()
    register() if args.action == 'register' else plan()


if __name__ == '__main__':
    main()
