"""封存集验收的流程工具（不进 T2 锁定，只编排；判定逻辑全在锁定的 t1_sealed_runner.py 里）。

select-plan  准备完成后：写 SELECT_PLAN.json（各段 K 取素材表、标注包、评估帧表、特征目录），供 t1_sealed_runner.py select 用
snapshot     用户先标完前几个检查点与各锚点时刻、存草稿后：从草稿记快照 controls/<asset>-truth-snapshot.json（拒绝覆盖）
register     用户标完并导出后：把冻结件移入 ground-truth/，登记表加 FROZEN 条目。登记前核对：已冻结、无缺项、源哈希与 T2_LOCK 一致、
             真值检查点网格与选时刻所用的标注网格完全相同、锁定的锚点时刻都在网格上、快照里的格一个没改；K 与素材表不同时如实记录
accept-plan  写 ACCEPT_PLAN.json（真值、评估帧表、特征目录），供 t1_sealed_runner.py accept 用

python t1_sealed_plan.py select-plan | register | accept-plan
"""
import argparse
import copy
import hashlib
import json
import sys
import time
from collections import Counter
from pathlib import Path

SEAL = Path(__file__).resolve().parent
BASE = SEAL.parent
RUN = BASE / 't1-matrix-20261104'
ROOT = BASE.parents[2]
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
GT = FC / 'ground-truth'
ACC = RUN / 'analysis' / 'sealed-acceptance'
ANCHORS = ACC / 'T2_LOCK_SUPPLEMENT_anchor_times.json'
sys.path.insert(0, str(RUN))
sys.path.insert(0, str(FC))
import sparse_annotate as sa  # noqa: E402
import t1_sealed_runner as runner  # noqa: E402

ASSETS = ['studio-02', 'studio-04', 'studio-07', 'studio-09', 'studio-13']


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def read(p):
    return json.loads(Path(p).read_text(encoding='utf-8'))


def save_new(path, value):
    with Path(path).open('x', encoding='utf-8', newline='\n') as f:
        json.dump(value, f, ensure_ascii=False, indent=1)
        f.write('\n')


def t2():
    return read(ACC / 'T2_LOCK.json')


def prep_files(a):
    return read(SEAL / 'SEALED_PREP.json')['assets'][a]['files']


def select_plan():
    lock = t2()
    assets = []
    for a in ASSETS:
        f = prep_files(a)
        if any(f[k]['sha256'] is None for k in ('annotation_bundle', 'schedule', 'features_1280', 'colour_1280')):
            raise SystemExit(f'{a} 准备未完成')
        assets.append({'asset_id': a, 'K': int(lock['material_table'][a]['declaredK']), 'annotation_bundle_path': f['annotation_bundle']['path'],
                       'schedule_path': f['schedule']['path'], 'reuse': {'features_dir': str(Path(f['features_1280']['path']).parent)},
                       'features_sha256': f['features_1280']['sha256'], 'colour_sha256': f['colour_1280']['sha256']})
    save_new(SEAL / 'SELECT_PLAN.json', {'schema': 'choreostage-sealed-select-plan-v1', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
                                         'prep_sha256': sha(SEAL / 'SEALED_PREP.json'), 'assets': assets})
    print(f"已写 SELECT_PLAN.json：{sha(SEAL / 'SELECT_PLAN.json')}")


SNAPSHOT_KEYS = ('source_id', 'source_sha256', 'image_size', 'K', 'setup_pts')


def ordered(truth):
    return sorted(truth['checkpoints'], key=lambda r: float(r['pts']))


def snap_row(row):
    return {'pts': row['pts'], 'source_frame_index': row.get('source_frame_index'), 'dancers': copy.deepcopy(row['dancers'])}


def row_at(truth, pts):
    hit = [r for r in truth['checkpoints'] if abs(float(r['pts']) - float(pts)) < 1e-6]
    return hit[0] if hit else None


def snapshot_of(truth, anchor_times):
    """登记前要核对的快照：从第一个检查点起连续标完的那一段（前几个检查点）+ 各锚点时刻的检查点。
    第一个检查点或任一锚点时刻未标完（或不在网格上）则拒绝。"""
    k = int(truth['K'])
    prefix = []
    for row in ordered(truth):
        if not sa.checkpoint_complete(row, k):
            break
        prefix.append(snap_row(row))
    if not prefix:
        raise ValueError('第一个检查点还没标完')
    anchors = []
    for t in anchor_times:
        row = row_at(truth, t)
        if row is None:
            raise ValueError(f'锚点时刻 {t} 不在检查点网格上')
        if not sa.checkpoint_complete(row, k):
            raise ValueError(f'锚点时刻 {t} 还没标完')
        anchors.append(snap_row(row))
    return {'schema': 'choreostage-sealed-truth-snapshot-v1', **{key: truth.get(key) for key in SNAPSHOT_KEYS},
            'anchor_times': [float(t) for t in anchor_times], 'prefix': prefix, 'anchors': anchors}


def snapshot_differences(snapshot, truth):
    """完整真值与快照逐项比较：表头每项一条、每个检查点一条；空 = 快照里的格都没改过。"""
    out = [f'{key}: 快照 {snapshot.get(key)!r}，现在 {truth.get(key)!r}' for key in SNAPSHOT_KEYS if snapshot.get(key) != truth.get(key)]
    for row in snapshot['prefix'] + snapshot['anchors']:
        now = row_at(truth, row['pts'])
        if now is None:
            out.append(f"pts={row['pts']} 不见了")
        elif now['dancers'] != row['dancers'] or now.get('source_frame_index') != row['source_frame_index']:
            out.append(f"pts={row['pts']} 与快照不同")
    return out


def registration_problems(asset, truth, grid, anchor_times, source_sha256, snapshot):
    """登记前核对；返回问题列表（空 = 可以登记）。"""
    problems = []
    if truth.get('review_status') != 'frozen':
        problems.append('未冻结')
    problems += sa.export_gate(truth)
    if truth.get('source_sha256') != source_sha256 or truth.get('source_id') != asset:
        problems.append('源哈希或编号与 T2_LOCK 不一致')
    cps = [float(c['pts']) for c in ordered(truth) if c.get('origin', 'grid') == 'grid']
    if [round(p, 6) for p in cps] != [round(float(p), 6) for p in grid]:
        problems.append('真值检查点网格与选时刻所用的标注网格不同')
    try:
        runner.anchor_indices_for(truth, anchor_times)
    except ValueError as e:
        problems.append(str(e))
    if snapshot is None:
        problems.append('没有前几个检查点与锚点时刻的快照')
    else:
        problems += snapshot_differences(snapshot, truth)
    return problems


def snapshot_path(a):
    return SEAL / 'controls' / f'{a}-truth-snapshot.json'


def take_snapshot(a):
    """用户标完前几个检查点与锚点时刻、存了草稿之后：从草稿记快照（拒绝覆盖）。只打印数量与哈希。"""
    draft = sa.load(sa.sparse_draft_path(ROOT, a))
    snap = snapshot_of(draft, read(ANCHORS)['assets'][a]['anchor_times'])
    snap['draft_sha256'] = sha(sa.sparse_draft_path(ROOT, a))
    snap['taken_at'] = time.strftime('%Y-%m-%dT%H:%M:%S%z')
    save_new(snapshot_path(a), snap)
    print(f"{a} 快照：前 {len(snap['prefix'])} 个检查点 + {len(snap['anchors'])} 个锚点时刻，{sha(snapshot_path(a))[:12]}")


def register():
    lock, anchors = t2(), read(ANCHORS)['assets']
    registry_path = GT / 'GROUND_TRUTH_REGISTRY.json'
    registry, raw = read(registry_path), registry_path.read_bytes()
    if (json.dumps(registry, ensure_ascii=False, indent=2) + '\n').encode('utf-8') != raw:
        raise SystemExit('登记表格式与 indent=2 往返不一致，拒绝改写')
    entries = {}
    for a in ASSETS:
        src, dst = ROOT / f'{a}.identity-truth.sparse.json', GT / f'{a}.identity-truth.sparse.json'
        if a in registry['formalTruth'] or dst.exists() or not src.exists():
            raise SystemExit(f'{a}：已登记、目标已存在或冻结件不存在')
        data = src.read_bytes()
        truth = json.loads(data)
        bundle = read(prep_files(a)['annotation_bundle']['path'])
        grid = runner.grid_candidates(bundle, int(truth['K']))
        snapshot = read(snapshot_path(a)) if snapshot_path(a).exists() else None
        problems = registration_problems(a, truth, grid, anchors[a]['anchor_times'], lock['sealed_sources'][a]['source_sha256'], snapshot)
        if problems:
            raise SystemExit(f'{a} 不能登记：{problems}')
        states = Counter(e['state'] for r in truth['checkpoints'] for e in r['dancers'].values())
        prov = truth.get('provenance', {})
        entries[a] = {'schema': truth['schema'], 'asset_id': a, 'status': 'FROZEN_SEALED_ACCEPTANCE', 'frozen_at': prov.get('frozen_at'),
                      'path': str(dst), 'sha256': sha(src), 'source_id': a, 'source_sha256': truth['source_sha256'], 'image_size': truth['image_size'],
                      'bundle_path': prov.get('bundle_path'), 'bundle_sha256': prov.get('bundle_sha256'), 'expected_k': int(truth['K']),
                      'material_table_k': lock['material_table'][a]['declaredK'], 'k_differs_from_material_table': int(truth['K']) != int(lock['material_table'][a]['declaredK']),
                      'detection_hz': truth.get('detection_hz'), 'video_fps': truth.get('video_fps'), 'checkpoint_interval_seconds': truth.get('checkpoint_interval_seconds'),
                      'setup_pts': truth.get('setup_pts'), 'grid_origin': 'setup_pts', 'checkpoints': len(truth['checkpoints']),
                      'completed_identity_states': sum(states.values()), 'visibility_counts': {k: states.get(k, 0) for k in sa.STATES},
                      'annotation_tool': 'sparse_annotate.py', 'authority': 'human: user annotated every cell (sealed acceptance)', 'frozen_export_by': 'user',
                      'anchor_times_locked': anchors[a]['anchor_times'],
                      'note': '封存集验收稀疏身份真值：用户标注，代理未补标、未改动；登记前核对网格与锁定锚点时刻。封存集只读一次。库内 blob 为 LF。',
                      'line_endings': 'LF'}
    for a in ASSETS:
        (ROOT / f'{a}.identity-truth.sparse.json').replace(GT / f'{a}.identity-truth.sparse.json')
        registry['formalTruth'][a] = entries[a]
    registry_path.write_bytes((json.dumps(registry, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    print(json.dumps({a: {'sha256': e['sha256'][:12], 'K': e['expected_k'], 'K_differs': e['k_differs_from_material_table'], 'checkpoints': e['checkpoints']}
                      for a, e in entries.items()}, ensure_ascii=False))


def accept_plan():
    registry = read(GT / 'GROUND_TRUTH_REGISTRY.json')['formalTruth']
    assets = []
    for a in ASSETS:
        rec, f = registry[a], prep_files(a)
        if sha(rec['path']) != rec['sha256']:
            raise SystemExit(f'{a} 真值哈希与登记表不一致')
        assets.append({'asset_id': a, 'truth_path': rec['path'], 'truth_sha256': rec['sha256'], 'truth_kind': 'sparse-identity-truth-v1',
                       'image_size': rec['image_size'], 'K': rec['expected_k'], 'schedule_path': f['schedule']['path'],
                       'reuse': {'features_dir': str(Path(f['features_1280']['path']).parent)}, 'features_sha256': f['features_1280']['sha256']})
    save_new(SEAL / 'ACCEPT_PLAN.json', {'schema': 'choreostage-sealed-accept-plan-v1', 'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
                                         'anchors_sha256': sha(ANCHORS), 'registry_sha256': sha(GT / 'GROUND_TRUTH_REGISTRY.json'), 'assets': assets})
    print(f"已写 ACCEPT_PLAN.json：{sha(SEAL / 'ACCEPT_PLAN.json')}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['select-plan', 'snapshot', 'register', 'accept-plan'])
    ap.add_argument('--asset', choices=ASSETS, default=None)
    args = ap.parse_args()
    if args.action == 'snapshot':
        if not args.asset:
            raise SystemExit('snapshot 需要 --asset')
        take_snapshot(args.asset)
        return
    {'select-plan': select_plan, 'register': register, 'accept-plan': accept_plan}[args.action]()


if __name__ == '__main__':
    main()
