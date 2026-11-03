"""由已冻结的逐帧真值生成稀疏身份真值草稿（2026-11-04 用户确认：studio-10 由 v2 转换、只复核待复核项）。

用法（仓库根目录）：
    python tools/research/fixed-camera/derive_sparse_draft.py --asset studio-10 --k 5 \
        --bundle .tmp-tests/research/2026-10-13-fixed-camera-tracking/studio-10-pilot/BUNDLE.json

- 逐帧真值路径与 SHA-256 取库内 `ground-truth/GROUND_TRUTH_REGISTRY.json` 的 `formalTruth[asset]`，
  文件哈希不符直接报错，不转换。
- 草稿写到仓库根 `<asset>.identity-truth.sparse.draft.json`（与标注工具重开时读的是同一个文件）；
  已有草稿时拒绝覆盖，避免冲掉已标进度。
- 之后从 launcher 打开该视频的稀疏标注：J 跳到待复核项，Y 确认派生值或重新标，清单清空后 Ctrl+E 导出。
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

import sparse_annotate as sa

REPO_ROOT = Path(__file__).resolve().parents[3]
REGISTRY = Path(__file__).resolve().parent / 'ground-truth' / 'GROUND_TRUTH_REGISTRY.json'


def registered_dense(asset, registry_path=REGISTRY):
    """返回 (dense, path, sha256)；注册表没有该视频或文件哈希不符时报错。"""
    registry = json.loads(Path(registry_path).read_text(encoding='utf-8'))
    entry = (registry.get('formalTruth') or {}).get(asset)
    if not entry:
        raise ValueError('注册表没有 %s 的正式真值' % asset)
    path = Path(entry['path'])
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if digest != entry['sha256']:
        raise ValueError('%s 的逐帧真值哈希不符：注册表 %s，文件 %s' % (asset, entry['sha256'], digest))
    return json.loads(raw), path, digest


def main(argv=None):
    parser = argparse.ArgumentParser(description='由冻结逐帧真值生成稀疏身份真值草稿')
    parser.add_argument('--asset', required=True)
    parser.add_argument('--bundle', required=True)
    parser.add_argument('--k', type=int, required=True)
    args = parser.parse_args(argv)
    dense, dense_path, digest = registered_dense(args.asset)
    bundle = json.loads(Path(args.bundle).read_text(encoding='utf-8'))
    target = sa.sparse_draft_path(REPO_ROOT, args.asset)
    if target.exists():
        raise SystemExit('已有草稿 %s，不覆盖；要重新转换请先自行移走该文件' % target)
    truth = sa.draft_from_dense(dense, bundle, args.k, dense_sha256=digest, dense_path=dense_path.name)
    for key, value in sa.bundle_provenance(args.bundle).items():
        truth['provenance'].setdefault(key, value)
    sa.save_atomic(truth, target)
    pending = sa.pending_items(truth)
    filled = sum(len(row['dancers']) for row in truth['checkpoints'])
    print(json.dumps({'draft': str(target), 'checkpoints': len(truth['checkpoints']), 'K': truth['K'],
                      'filled_states': filled, 'pending_review': len(pending),
                      'pending': [(item['pts'], item['dancer'], item['reason']) for item in pending]},
                     ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
