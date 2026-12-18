"""冻结 T1 候选（读验证集之前）：写 analysis/lock/T1_LOCK.json。

记录：锁定的身份配置、二次认领、置信度、τh、协议与上限下限；相关代码文件与关键函数的 SHA-256（原样字节与 LF 归一两种，
因为仓库开着 core.autocrlf，检出后工作区可能变成 CRLF）；开发集结果；验证集三段视频的源文件 SHA 与真值文件 SHA
（只算哈希，不解码、不读内容、不评分）；事先声明的三行验证评分与通过标准。

python t1_lock.py            写 LOCK（lock_commit 留空）
python t1_lock.py --commit <sha>   把锁定提交号写进 LOCK（第二次提交用）
python t1_lock.py --verify   核对当前文件与 LOCK 是否一致
测试：python -m unittest test_t1_lock -v
"""
import argparse
import ast
import hashlib
import inspect
import json
import subprocess
import sys
import time
from pathlib import Path

RUN = Path(__file__).resolve().parent
ROOT = Path(r'C:\Users\zhou_\Documents\Visualizing Dance Choreography')
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
LOCK = RUN / 'analysis' / 'lock' / 'T1_LOCK.json'
ROOTS = ['t1_grading_v6.py', 't1_replay_v6.py', 't1_v6.py', 't1_identity.py', 't1_lock.py', 't1_locked_eval.py', 't1_lock_devcheck.py',
         'test_t1_reclaim.py', 'test_t1_v6.py', 'test_t1_identity_export.py', 'test_t1_v3.py', 'test_t1_lock.py']
EXTRA = [RUN / 'PLAN.json', FC / 'T1_PROTOCOL.json', FC / 'SUITE_POLICY.json', FC / 'test_sparse_metrics.py', FC / 'test_sparse_metrics_v2.py']
VALIDATION = ['studio-01', 'studio-03', 'studio-11']
SOURCE_DIR = Path(r'C:\Users\zhou_\Desktop\case2.0')


def file_hashes(path):
    data = Path(path).read_bytes()
    return {'sha256': hashlib.sha256(data).hexdigest(), 'sha256_lf': hashlib.sha256(data.replace(b'\r\n', b'\n')).hexdigest(), 'bytes': len(data)}


def function_hash(module, name):
    src = inspect.getsource(getattr(module, name)).replace('\r\n', '\n')
    return hashlib.sha256(src.encode('utf-8')).hexdigest()


def verify(lock):
    """按 LF 归一的哈希核对锁定的每个文件；返回问题列表（空 = 一致）。"""
    problems = []
    for path, h in lock['code'].items():
        p = Path(path)
        if not p.exists():
            problems.append({'path': path, 'problem': 'missing'})
        elif file_hashes(p)['sha256_lf'] != h['sha256_lf']:
            problems.append({'path': path, 'problem': 'changed'})
    return problems


def closure():
    seen, todo = set(), [RUN / r for r in ROOTS]
    while todo:
        f = todo.pop()
        if f in seen or not f.exists():
            continue
        seen.add(f)
        for node in ast.walk(ast.parse(f.read_text(encoding='utf-8'))):
            names = [n.name for n in node.names] if isinstance(node, ast.Import) else ([node.module] if isinstance(node, ast.ImportFrom) and node.module else [])
            for n in names:
                for base in (RUN, FC):
                    p = base / (n.split('.')[0] + '.py')
                    if p.exists():
                        todo.append(p)
    return sorted(seen | set(EXTRA), key=str)


def build():
    sys.path.insert(0, str(RUN))
    sys.path.insert(0, str(FC))
    import sparse_metrics as sm
    import sparse_metrics_v2 as sm2
    import t1_identity as ti
    import t1_replay_v5 as rv5
    import t1_v3 as v3
    import t1_v6 as v6
    grid = next(g for g in ti.GRID if g['name'] == 'osnet-t60-ax-l60')
    reclaim = next(v for v in rv5.VARIANTS if v['name'] == 't1-d0.75-r30')
    protocol = json.loads((FC / 'T1_PROTOCOL.json').read_text(encoding='utf-8'))
    g6 = json.loads((RUN / 'analysis' / 'v6' / 'grading_v6.json').read_text(encoding='utf-8'))

    def dev_row(rv):
        r = next(x for x in g6['rows'] if (x['size'], x['grid'], x['reclaim'], x['calib'], x['t_high']) == (1280, 'osnet-t60-ax-l60', rv, 'd1-0_d3-0', 0.3))
        return {k: r[k] for k in ('name', 'rank', 'correct', 'errors', 'errors_by_video', 'worst_errors', 'worst_video', 'missing', 'overlap')} | {
            'studio_08_report_only': {k: r['report_only']['studio-08'][k] for k in ('correct', 'errors', 'missing', 'overlap')}}

    policy = json.loads((FC / 'SUITE_POLICY.json').read_text(encoding='utf-8'))
    inv = {c['id']: c for c in policy['studioCases']}
    registry = json.loads((FC / 'ground-truth' / 'GROUND_TRUTH_REGISTRY.json').read_text(encoding='utf-8'))
    validation = {}
    for vid in VALIDATION:
        src = SOURCE_DIR / f'{vid}.mp4'
        h = file_hashes(src)
        truth_candidates = sorted(str(p) for p in (FC / 'ground-truth').glob(f'{vid}*'))
        validation[vid] = {'source_path': str(src), 'source_sha256': h['sha256'], 'source_bytes': h['bytes'],
                           'suite_policy_sha256': inv[vid]['sourceSHA256'], 'suite_policy_annotation_status': inv[vid].get('annotationStatus'),
                           'declared_k': inv[vid].get('declaredK'), 'declared_scenario': inv[vid].get('declaredScenario'),
                           'source_matches_suite_policy': h['sha256'] == inv[vid]['sourceSHA256'],
                           'truth_registered': vid in registry['formalTruth'], 'truth_files': truth_candidates,
                           'truth_sha256': {p: file_hashes(p)['sha256'] for p in truth_candidates} or None,
                           'note': '只算源文件哈希，未解码、未读帧；真值登记表与 ground-truth 目录里都没有该视频的真值文件' if not truth_candidates else '只算哈希'}
    files = closure()
    code = {str(p): file_hashes(p) for p in files}
    head = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', 'HEAD'], capture_output=True, text=True).stdout.strip()
    lock = {
        'schema': 'choreostage-t1-lock-v1',
        'locked_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'locked_before_reading_validation': True,
        'lock_commit': None,
        'lock_commit_note': '锁定提交（第一次提交）固定本文件之外的所有文件与本文件除 lock_commit 外的内容；提交号在紧接着的第二次提交里写入本字段。',
        'base_head_before_lock': head,
        'identity_config': {'size': 1280, 'grid': grid['name'], 'grid_params': grid, 'identity_defaults': dict(ti.DEFAULTS)},
        'reclaim': {'name': reclaim['name'], 'params': {k: v for k, v in reclaim.items() if k != 'name'},
                    'rules': '规则 2 排他（H1 排除后恰剩一个编号）→ 规则 1 位置续接（H3 择一，歧义窗 0.5 s）→ 规则 3 残余池外观（m_res 0.3、最高 z > 0），迭代到一整轮没有新认领'},
        'confidence': {'orig': '次优裕度（补桥链取邻链最小值，种子 ∞）', 'rule1': '锚链 raw 的最小值', 'rule2': 'min(1, 其余编号最小重叠秒数 / 3)',
                       'rule3': '池内 z 裕度（z_top − z_second）', 'delta': {'orig': 0, 'r1': 0, 'r2': 0, 'r3': 0},
                       'call': "t1_v6.confidences(chains, delta={}, rule2='overlap')"},
        'tiers': {'rule': '置信度 ≥ τh 显示编号，否则留空（t1_v3.two_tier；恰好等于 τh 算显示）', 't_high': 0.3},
        'protocol': {'path': str(FC / 'T1_PROTOCOL.json'), 'protocolVersion': protocol['protocolVersion'], 'scoringRevision': protocol['scoringRevision'],
                     'hard_cap_max_worst_video_errors': protocol['hardCap']['max'], 'coverage_floor_min_correct': protocol['coverageFloor']['minimumCorrect'],
                     'split': protocol['split']},
        'choice': {'candidates_tied_on_development': ['t1-d0.75-r15', 't1-d0.75-r30'], 'chosen': 't1-d0.75-r30',
                   'reason': 'r15 与 r30 在开发集上各项合计并列（正确 506、错认 1、漏检 177、重叠格 39）；选 r30 的理由是更保守：规则 3 要求外观裕度 ≥ 0.3 才认领。',
                   'cell_level': '两者不是逐格相同：studio-06 有 5 格不同（45 s 4 号、55 s 4 号与 10 号、130 s 2 号、135 s 2 号），正确格两边各多 2 格，合计相同；其余 4 段逐格相同。',
                   'decided': '本决定在读取任何验证集内容之前作出（2026-11-08，用户）'},
        'development_result': {'locked_row_r30': dev_row('t1-d0.75-r30'), 'tied_row_r15': dev_row('t1-d0.75-r15')},
        'functions': {'t1_identity.second_claim': function_hash(ti, 'second_claim'), 't1_identity.run_identity': function_hash(ti, 'run_identity'),
                      't1_v6.confidences': function_hash(v6, 'confidences'), 't1_v6.rule2_raw': function_hash(v6, 'rule2_raw'),
                      't1_v3.two_tier': function_hash(v3, 'two_tier'), 'sparse_metrics.score': function_hash(sm, 'score'),
                      'sparse_metrics_v2.score_v2': function_hash(sm2, 'score_v2')},
        'code': code,
        'validation_inputs': validation,
        'validation_rows_declared': [
            {'row': 1, 'what': '锁定行', 'config': '1280 osnet-t60-ax-l60', 'reclaim': 't1-d0.75-r30', 'confidence': '上面的锁定置信度，δ 全 0', 't_high': 0.3},
            {'row': 2, 'what': '同配置同 τh、二次认领关闭（v3 基线对照）', 'config': '1280 osnet-t60-ax-l60', 'reclaim': 'off', 't_high': 0.3},
            {'row': 3, 'what': 'v3 历史第 1 名', 'config': '1280 osnet-t60-a30-l30', 'reclaim': 'off', 't_high': 0.0}],
        'validation_rules': '只跑这三行，不跑网格、不跑别的 τh 与变体；验证集评分结果不得用于再次选择。',
        'validation_pass_criterion': {'per_video_errors_max': 1, 'pooled_correct_rate_min': 0.60,
                                      'rate_definition': '三段合计正确格 / 三段合计计分格（与开发集 70%、studio-08 52% 同一口径）',
                                      'if_pass': 'T1 交付候选，下一步转产品实现，封存集继续不读',
                                      'if_fail': '写明哪条没过、差多少，回开发集；协议记一笔「验证集已读一次」，此后再开发不得再读验证集，最终验收只剩封存集'},
        'sealed_set_read': False,
    }
    return lock


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--commit')
    ap.add_argument('--verify', action='store_true')
    args = ap.parse_args()
    if args.verify:
        lock = json.loads(LOCK.read_text(encoding='utf-8'))
        problems = verify(lock)
        print(json.dumps({'files': len(lock['code']), 'problems': problems}, ensure_ascii=False, indent=1))
        raise SystemExit(1 if problems else 0)
    if args.commit:
        lock = json.loads(LOCK.read_text(encoding='utf-8'))
        lock['lock_commit'] = args.commit
        LOCK.write_text(json.dumps(lock, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')
        print('lock_commit =', args.commit)
        return
    lock = build()
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    LOCK.write_text(json.dumps(lock, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')
    print(json.dumps({'files': len(lock['code']), 'validation': {k: {kk: v[kk] for kk in ('source_matches_suite_policy', 'truth_registered', 'truth_files', 'suite_policy_annotation_status')}
                                                                  for k, v in lock['validation_inputs'].items()}}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
