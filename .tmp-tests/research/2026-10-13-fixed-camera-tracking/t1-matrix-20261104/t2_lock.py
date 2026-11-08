"""T2 锁定（封存集验收之前）：冻结设计草案全文、相关代码与数据文件哈希、封存集 PLAN、验收专用策略、
五段封存视频源文件哈希（只取哈希）、素材表里的 K 与时长。到验收跑完为止，登记的文件一个字节不改；改了就作废重来。

python t2_lock.py --build            写 analysis/sealed-acceptance/T2_LOCK.json（拒绝覆盖）
python t2_lock.py --commit <sha>     把锁定提交号写回 LOCK（只改 lock_commit）
python t2_lock.py --verify           核对登记的文件
"""
import argparse
import ast
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

RUN = Path(__file__).resolve().parent
ROOT = RUN.parents[3]
FC = ROOT / 'tools' / 'research' / 'fixed-camera'
OUT = RUN / 'analysis' / 'sealed-acceptance'
LOCK = OUT / 'T2_LOCK.json'
ROOTS = ['t1_sealed_runner.py', 't2_lock.py', 'test_t1_sealed_runner.py', 'test_t2_lock.py', 'test_t1_anchor_sim.py', 'test_t1_anchor_combo.py',
         'test_t1_anchor_combo_r2.py', 'test_t1_anchor_combo_r3.py', 'test_t1_anchor_combo_r3s.py']
EXTRA = [RUN / 'analysis' / 'anchor-sim-combo' / 'r3' / 'DESIGN_FREEZE.md', OUT / 'PLAN.json', FC / 'SEALED_ACCEPTANCE_POLICY.json', FC / 'SUITE_POLICY.json',
         FC / 'policy.py', FC / 'T1_PROTOCOL.json', RUN / 'analysis' / 'lock' / 'T1_LOCK.json', RUN / 'PLAN.json',
         OUT / 'runner-reproduce' / 'reproduce.json', RUN / 'analysis' / 'anchor-sim-combo' / 'r3' / 'results.json',
         RUN / 'analysis' / 'anchor-sim-combo' / 'r3' / 'seeded' / 'results.json']
SEALED = ['studio-02', 'studio-04', 'studio-07', 'studio-09', 'studio-13']


def file_hashes(path):
    data = Path(path).read_bytes()
    return {'sha256': hashlib.sha256(data).hexdigest(), 'sha256_lf': hashlib.sha256(data.replace(b'\r\n', b'\n')).hexdigest(), 'bytes': len(data)}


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
    return sorted(seen, key=str)


def verify(lock):
    """按 LF 归一的哈希核对登记的每个文件；返回问题列表（空 = 一致）。"""
    problems = []
    for path, h in sorted(lock['files'].items()):
        p = Path(path)
        if not p.exists():
            problems.append({'path': path, 'problem': 'missing'})
        elif file_hashes(p)['sha256_lf'] != h['sha256_lf']:
            problems.append({'path': path, 'problem': 'changed'})
    return problems


def rel(p):
    try:
        return Path(p).resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return str(p)


def build():
    if LOCK.exists():
        raise SystemExit('T2_LOCK.json 已存在，拒绝覆盖')
    sys.path.insert(0, str(FC))
    import policy as pol
    acc = json.loads((FC / 'SEALED_ACCEPTANCE_POLICY.json').read_text(encoding='utf-8'))
    plan = json.loads((OUT / 'PLAN.json').read_text(encoding='utf-8'))
    design = RUN / 'analysis' / 'anchor-sim-combo' / 'r3' / 'DESIGN_FREEZE.md'
    files = {str(p): file_hashes(p) for p in closure() + EXTRA}
    sources = {}
    for a in SEALED:
        row = pol.verify_asset(acc, a, 'tracking')  # 读源文件只为算哈希与核对大小，不解码
        sources[a] = {'source_path': row['sourcePath'], 'source_sha256': row['sourceSHA256'], 'byte_size': row['byteSize'], 'hash_verified': True}
    head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    lock = {
        'schema': 'choreostage-t2-lock-v1', 'locked_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'), 'locked_before_reading_sealed': True,
        'base_commit': head, 'lock_commit': None, 'lock_commit_note': '本文件随锁定提交入库，之后的一笔提交只把那个提交号写进 lock_commit',
        'rule': '到验收跑完为止，下列 files 一个字节不改；改了就作废重来。封存集只读一次。',
        'design_freeze': {'path': rel(design), **file_hashes(design), 'text': design.read_text(encoding='utf-8')},
        'sealed_plan': {'path': rel(OUT / 'PLAN.json'), **file_hashes(OUT / 'PLAN.json'), 'criteria_verbatim': plan['criteria_verbatim'],
                        'predictions_verbatim': plan['predictions_verbatim'], 'outcome_verbatim': plan['outcome_verbatim']},
        'policies': {'acceptance': {'path': rel(FC / 'SEALED_ACCEPTANCE_POLICY.json'), **file_hashes(FC / 'SEALED_ACCEPTANCE_POLICY.json'),
                                    'note': '封存集验收专用：只为五段放开标注与跟踪；只在封存集命令里用 --policy 传入'},
                     'suite': {'path': rel(FC / 'SUITE_POLICY.json'), **file_hashes(FC / 'SUITE_POLICY.json'), 'note': '未改，仍拒绝封存集（DENY_SEALED）'}},
        'sealed_sources': sources,
        'material_table': {a: {k: acc_case.get(k) for k in ('declaredK', 'durationSeconds', 'width', 'height', 'nominalFrameRate', 'declaredScenario', 'metadataVerified')}
                           for a in SEALED for acc_case in [next(c for c in json.loads((FC / 'SUITE_POLICY.json').read_text(encoding='utf-8'))['studioCases'] if c['id'] == a)]},
        'rows_declared': [
            {'row': 'frozen', 'what': '冻结设计（DESIGN_FREEZE.md 全流程，n = 3，不用真值选时刻，拼接种子 = 锚点点击）'},
            {'row': 'no_second_claim', 'what': '同配置、关二次认领（切分照做，规则 1 / 2 / 3 都不生效）'},
            {'row': 'v3_top', 'what': 'v3 历史第 1 名 1280 osnet-t60-a30-l30 · 二次认领关 · τh 0，全自动 run_identity，种子 = 同一组锚点点击（封存集没有 setup）'}],
        'rows_rule': '只跑这三行；不跑别的变体、别的 n、别的 τ；结果只用来判通过与否',
        'runner': {'path': rel(RUN / 't1_sealed_runner.py'), 'reproduce': rel(OUT / 'runner-reproduce' / 'reproduce.json'),
                   'reproduce_note': '九段上与 r3/seeded 流程逐格相同（all_identical = true）'},
        'procedure': ['准备（只记耗时、数量、SHA，不看画面、不统计内容）：候选包、评估帧表、1280 检测、OSNet 特征、颜色描述子、BoxMOT 1280 短轨迹；标注用候选包只放原始帧与检测框（框 id 为帧内序号）',
                      '不用真值选时刻：t1_sealed_runner.py select（标注网格 + 检测框），结果写进 T2_LOCK_SUPPLEMENT 并提交，之后才标真值',
                      '用户标注五段稀疏真值（标注工具 --k 用素材表的 K），冻结登记；登记前核对真值检查点网格与选时刻所用网格一致、锁定的锚点时刻都在网格上',
                      '一次性运行 t1_sealed_runner.py accept（运行前核对本 LOCK 与 T1_LOCK；输出目录已存在则拒绝），按 PLAN 标准判定'],
        'files': {k: v for k, v in sorted(files.items())}}
    OUT.mkdir(parents=True, exist_ok=True)
    with LOCK.open('x', encoding='utf-8', newline='\n') as f:
        json.dump(lock, f, ensure_ascii=False, indent=1)
        f.write('\n')
    print(f"T2_LOCK.json：{len(files)} 个文件；{file_hashes(LOCK)['sha256']}")


def set_commit(sha):
    data = json.loads(LOCK.read_text(encoding='utf-8'))
    if data.get('lock_commit'):
        raise SystemExit('lock_commit 已写过')
    data['lock_commit'] = sha
    LOCK.write_text(json.dumps(data, ensure_ascii=False, indent=1) + '\n', encoding='utf-8', newline='\n')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--build', action='store_true')
    ap.add_argument('--commit')
    ap.add_argument('--verify', action='store_true')
    args = ap.parse_args()
    if args.build:
        build()
    elif args.commit:
        set_commit(args.commit)
    else:
        problems = verify(json.loads(LOCK.read_text(encoding='utf-8')))
        print(json.dumps({'files': len(json.loads(LOCK.read_text(encoding='utf-8'))['files']), 'problems': problems}, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
