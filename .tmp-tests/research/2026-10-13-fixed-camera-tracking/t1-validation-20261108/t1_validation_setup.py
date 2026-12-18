"""验证集 setup：从用户在标注工具里标的前缀检查点推出舞者种子，规则与开发集 t1_setup.derive_setup 相同。

开发集的种子是 derive_setup 在**全量**冻结真值上推出的：主帧 = 可选主舞数最多的检查点（并列取最早），
其余主舞各取最早可选的检查点补选。验证集要在真值标完之前把 setup 写定，所以只用前缀：
从第一个检查点起按时间顺序标，直到出现第一个「K 位主舞全部可选」的检查点为止（含）。
这个检查点就是全量规则下的主帧（K 是可选数的上限，并列取最早），之后不会再补选，
所以前缀推出的 setup 与全量规则推出的逐字节相同（test_t1_validation_setup 覆盖）。
若整段都没有这样的检查点，只能等全量真值标完再按原规则推（basis = full_truth_...）。

本脚本只读：标注工具的草稿（仓库根目录 <asset>.identity-truth.sparse.draft.json）、标注用候选包
（只有原始帧和检测框）、候选包原件（核对两者帧与检测框完全相同）。不读任何跟踪、链或身份输出。

python t1_validation_setup.py check [--asset studio-01]   只报告每段还要标到哪个检查点；不写文件
python t1_validation_setup.py write                        三段都满足后写 controls/<asset>-setup*.json
                                                           与 t1-matrix-20261104/analysis/lock/T1_LOCK_SUPPLEMENT.json（拒绝覆盖）
"""
import argparse
import copy
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
MATRIX = HERE.parent / 't1-matrix-20261104'
sys.path.insert(0, str(MATRIX))
import t1_lock as tl  # noqa: E402
import t1_setup  # noqa: E402

sa = t1_setup.sa
ROOT = tl.ROOT
ASSETS = ['studio-01', 'studio-03', 'studio-11']
EXPECTED_K = {'studio-01': 4, 'studio-03': 5, 'studio-11': 6}
CONTROLS = HERE / 'controls'
PREP = HERE / 'VALIDATION_PREP.json'
SUPPLEMENT = MATRIX / 'analysis' / 'lock' / 'T1_LOCK_SUPPLEMENT.json'
BASIS_FIRST = 'first_checkpoint_with_all_k_seedable'
BASIS_FULL = 'full_truth_no_checkpoint_with_all_k_seedable'


def ordered(truth):
    return sorted(truth['checkpoints'], key=lambda row: float(row['pts']))


def seedable_count(truth, row, bundle):
    """单个检查点上可选的主舞数：直接用 derive_setup 在只含这一点的真值上跑，不另写规则。"""
    one = {'K': truth['K'], 'source_sha256': truth['source_sha256'], 'checkpoints': [row]}
    setup, _ = t1_setup.derive_setup(truth.get('source_id'), one, bundle)
    return len(setup['selections'])


def prefix_status(truth, bundle):
    k = int(truth['K'])
    rows = ordered(truth)
    counts = []
    for index, row in enumerate(rows):
        if not sa.checkpoint_complete(row, k):
            return {'ready': False, 'next_pts': float(row['pts']), 'reason': 'checkpoint_incomplete', 'seedable_by_checkpoint': counts}
        n = seedable_count(truth, row, bundle)
        counts.append({'pts': float(row['pts']), 'seedable': n, 'K': k})
        if n == k:
            return {'ready': True, 'end_index': index, 'end_pts': float(row['pts']), 'basis': BASIS_FIRST, 'seedable_by_checkpoint': counts}
    if not rows:
        return {'ready': False, 'next_pts': None, 'reason': 'no_checkpoints', 'seedable_by_checkpoint': counts}
    return {'ready': True, 'end_index': len(rows) - 1, 'end_pts': float(rows[-1]['pts']), 'basis': BASIS_FULL, 'seedable_by_checkpoint': counts}


def check_k(asset, truth):
    expected = EXPECTED_K.get(asset)
    if expected is not None and int(truth['K']) != expected:
        raise ValueError(f'{asset} 草稿的 K={truth["K"]}，与登记的 {expected} 不一致；确认人数后再推 setup')


def check_same_frames(annotation, pilot):
    """标注用候选包只删了跟踪字段；帧、检测框、分辨率、源哈希必须与候选包原件完全相同。"""
    for key in ('asset_id', 'source_sha256', 'width', 'height', 'frames'):
        if annotation.get(key) != pilot.get(key):
            raise ValueError(f'标注用候选包与候选包原件的 {key} 不一致')


def prefix_truth(truth, end_index):
    out = {key: truth[key] for key in ('source_id', 'source_sha256', 'K') if key in truth}
    out['checkpoints'] = copy.deepcopy(ordered(truth)[:end_index + 1])
    return out


def derive_from_prefix(asset, truth, bundle):
    if truth.get('source_id') != asset or bundle.get('asset_id') != asset:
        raise ValueError(f'草稿或候选包不是 {asset}')
    if truth.get('source_sha256') != bundle.get('source_sha256'):
        raise ValueError(f'{asset} 草稿与候选包的 source_sha256 不一致')
    check_k(asset, truth)
    status = prefix_status(truth, bundle)
    if not status['ready']:
        raise ValueError(f"{asset} 还不能推 setup：需要标到 pts={status['next_pts']} s（{status['reason']}）")
    setup, derivation = t1_setup.derive_setup(asset, prefix_truth(truth, status['end_index']), bundle)
    if derivation['unseeded_dancers']:
        raise ValueError(f"{asset} 有主舞在整个前缀里都不可选：{derivation['unseeded_dancers']}")
    derivation['validation_prefix'] = {
        'basis': status['basis'], 'checkpoint_pts': [float(r['pts']) for r in ordered(truth)[:status['end_index'] + 1]],
        'seedable_by_checkpoint': status['seedable_by_checkpoint'],
        'note': 'derive_setup applied to the annotated prefix ending at the first checkpoint where all K dancers are seedable; '
                'identical to applying it to the full truth (that checkpoint is the full-rule primary and nothing is left to back-fill)'}
    return setup, derivation, status


def prefix_snapshot(truth, end_index):
    keys = ('source_id', 'source_sha256', 'image_size', 'K', 'setup_pts', 'video_fps', 'checkpoint_interval_seconds')
    return {'schema': 'choreostage-t1-validation-setup-prefix-v1', **{k: truth.get(k) for k in keys},
            'checkpoints': [{'pts': r['pts'], 'source_frame_index': r['source_frame_index'], 'dancers': copy.deepcopy(r['dancers'])}
                            for r in ordered(truth)[:end_index + 1]]}


def prefix_differences(snapshot, truth):
    """完整真值与推种子时的前缀快照逐项比较；返回差异列表（空 = 前缀没改过）。"""
    out = []
    for key in ('source_id', 'source_sha256', 'image_size', 'K', 'setup_pts'):
        if snapshot.get(key) != truth.get(key):
            out.append(f'{key}: {snapshot.get(key)!r} → {truth.get(key)!r}')
    rows = {round(float(r['pts']), 6): r for r in truth['checkpoints']}
    for snap in snapshot['checkpoints']:
        row = rows.get(round(float(snap['pts']), 6))
        if row is None:
            out.append(f"pts={snap['pts']}: 完整真值里没有这个检查点")
            continue
        if row['source_frame_index'] != snap['source_frame_index']:
            out.append(f"pts={snap['pts']}: 帧号 {snap['source_frame_index']} → {row['source_frame_index']}")
        dancers = row.get('dancers') or {}
        for d in sorted(set(snap['dancers']) | set(dancers), key=int):
            if snap['dancers'].get(d) != dancers.get(d):
                out.append(f"pts={snap['pts']} 主舞 {d}: {snap['dancers'].get(d)!r} → {dancers.get(d)!r}")
    return out


def setup_meta(asset, truth, bundle):
    k, setup_pts, duration = sa.bundle_grid_args(bundle, int(truth['K']))
    if abs(float(truth['setup_pts']) - setup_pts) > 1e-6:
        raise ValueError(f"{asset} 草稿的 setup_pts={truth['setup_pts']} 与候选包推出的 {setup_pts} 不一致")
    return {'asset_id': asset, 'source_sha256': bundle['source_sha256'], 'K': int(k), 'image_size': [int(bundle['width']), int(bundle['height'])],
            'start_pts': float(truth['setup_pts']), 'end_pts': float(duration), 'video_fps': sa.bundle_fps(bundle),
            'checkpoint_interval_seconds': float(truth.get('checkpoint_interval_seconds') or sa.CHECKPOINT_INTERVAL_SECONDS),
            'checkpoints_total': len(truth['checkpoints'])}


# ---------- 命令行 ----------

def rel(path):
    try:
        return Path(path).resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return str(path)


def registered(path, sha):
    actual = tl.file_hashes(path)['sha256']
    if actual != sha:
        raise SystemExit(f'{path} 的 SHA-256 与 VALIDATION_PREP.json 登记的不一致')
    return {'path': rel(path), 'sha256': sha}


def load_asset(asset, prep):
    files = prep['assets'][asset]['files']
    entries = {k: registered(files[k]['path'], files[k]['sha256']) for k in ('annotation_bundle', 'pilot_bundle', 'schedule')}
    annotation = t1_setup.read(files['annotation_bundle']['path'])
    check_same_frames(annotation, t1_setup.read(files['pilot_bundle']['path']))
    draft_path = sa.sparse_draft_path(ROOT, asset)
    truth = sa.load(draft_path) if draft_path.exists() else None
    return truth, annotation, draft_path, entries


def load_prep():
    prep = t1_setup.read(PREP)
    if isinstance(prep['assets'], list):
        prep['assets'] = {a['asset_id']: a for a in prep['assets']}
    return prep


def check(assets):
    prep = load_prep()
    for asset in assets:
        truth, annotation, draft_path, _ = load_asset(asset, prep)
        if truth is None:
            print(f'{asset}：还没有草稿（{rel(draft_path)}），从第一个检查点 0 s 开始标')
            continue
        check_k(asset, truth)
        s = prefix_status(truth, annotation)
        seen = '，'.join(f"{c['pts']:g} s 可选 {c['seedable']}/{c['K']}" for c in s['seedable_by_checkpoint']) or '无'
        if s['ready']:
            tail = '（整段都没有 K 人全可选的检查点，按全量真值推）' if s['basis'] == BASIS_FULL else ''
            print(f"{asset}：够了，前缀标到 {s['end_pts']:g} s 即可推 setup{tail}；已标检查点：{seen}")
        else:
            print(f"{asset}：还要标 pts={s['next_pts']:g} s 的检查点（K={truth['K']}，按时间顺序）；已标完整的检查点：{seen}")


def write():
    lock = json.loads(tl.LOCK.read_text(encoding='utf-8'))
    problems = tl.verify(lock)
    if problems:
        raise SystemExit(f'锁定代码与 T1_LOCK 不一致，拒绝写 setup：{problems[:5]}')
    targets = [SUPPLEMENT] + [CONTROLS / f'{a}-setup{s}.json' for a in ASSETS for s in ('', '.derivation', '.truth-prefix')]
    existing = [rel(p) for p in targets if p.exists()]
    if existing:
        raise SystemExit(f'拒绝覆盖：{existing}')
    prep = load_prep()
    built = {}
    for asset in ASSETS:
        truth, annotation, draft_path, entries = load_asset(asset, prep)
        if truth is None:
            raise SystemExit(f'{asset} 还没有草稿')
        setup, derivation, status = derive_from_prefix(asset, truth, annotation)
        built[asset] = (truth, annotation, draft_path, entries, setup, derivation, status)
    out = {}
    for asset, (truth, annotation, draft_path, entries, setup, derivation, status) in built.items():
        paths = {'setup': CONTROLS / f'{asset}-setup.json', 'derivation': CONTROLS / f'{asset}-setup.derivation.json',
                 'truth_prefix': CONTROLS / f'{asset}-setup.truth-prefix.json'}
        t1_setup.save_new(paths['setup'], setup)
        t1_setup.save_new(paths['derivation'], derivation)
        t1_setup.save_new(paths['truth_prefix'], prefix_snapshot(truth, status['end_index']))
        out[asset] = {**setup_meta(asset, truth, annotation),
                      **{k: {'path': rel(p), **tl.file_hashes(p)} for k, p in paths.items()},
                      'basis': status['basis'], 'prefix_checkpoint_pts': derivation['validation_prefix']['checkpoint_pts'],
                      'primary_checkpoint_pts': derivation['primary_checkpoint_pts'], 'selections': len(setup['selections']),
                      'draft_at_derivation': {'path': rel(draft_path), **tl.file_hashes(draft_path)}, **entries}
    supplement = {
        'schema': 'choreostage-t1-lock-supplement-v1', 'kind': 'validation_setup',
        'created_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'lock': {'path': rel(tl.LOCK), 'lock_commit': lock['lock_commit'], **tl.file_hashes(tl.LOCK), 'locked_code_verified': True},
        'note': '只登记验证集 setup 输入（K、起止、分辨率、舞者种子）；T1_LOCK.json 与锁定代码一个字节没改。'
                'setup 写定于验证集真值标完、任何身份输出被查看、任何评分之前。完整真值冻结后，'
                '其前缀检查点必须与 truth_prefix 快照完全相同（prefix_differences 为空）。',
        'rule': {'text': __doc__.strip().split('\n\n')[1],
                 'derive_setup': {'path': rel(t1_setup.__file__), **tl.file_hashes(t1_setup.__file__),
                                  'function_sha256': tl.function_hash(t1_setup, 'derive_setup')},
                 'generator': {'path': rel(__file__), **tl.file_hashes(__file__)},
                 'annotator': {'path': rel(sa.__file__), **tl.file_hashes(sa.__file__)}},
        'assets': out}
    t1_setup.save_new(SUPPLEMENT, supplement)
    print(json.dumps({a: {k: v for k, v in o.items() if k in ('K', 'start_pts', 'end_pts', 'image_size', 'basis', 'prefix_checkpoint_pts', 'selections')}
                      for a, o in out.items()}, ensure_ascii=False, indent=1))
    print(f'已写 {rel(SUPPLEMENT)}：{tl.file_hashes(SUPPLEMENT)["sha256"]}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('action', choices=['check', 'write'])
    ap.add_argument('--asset', choices=ASSETS)
    args = ap.parse_args()
    if args.action == 'check':
        check([args.asset] if args.asset else ASSETS)
    else:
        write()


if __name__ == '__main__':
    main()
