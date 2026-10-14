"""Read authorized cached previews; write only OSNet numeric annotation features."""
import argparse
import importlib.util
import json
import math
import platform
import sys
from pathlib import Path

import ground_truth as gt
from bundle_io import load_bundle, save_json_new
from continuation import (MODEL_CONTRACT, PARAMETERS, PREPROCESSING, PURPOSE, SCHEMA,
                          SIDECAR, detection_key, load_appearance)
from policy import digest, host_path, read_json

DEFAULT_LOADER = (Path('C:/Users/zhou_/.codex/worktrees/51e2/Visualizing Dance Choreography') /
                  '.tmp-tests/mainline-20261007/reid-runtime/infer_embeddings.py')


def image_tensor(image, bbox):
    import numpy as np
    import torch
    from PIL import Image

    bounds = (math.floor(bbox[0]), math.floor(bbox[1]), math.ceil(bbox[2]), math.ceil(bbox[3]))
    crop = image.crop(bounds).convert('RGB').resize((128, 256), Image.Resampling.BILINEAR)
    array = np.asarray(crop, dtype=np.float32).transpose(2, 0, 1).copy()/255.0
    tensor = torch.from_numpy(array)
    mean = torch.tensor(PREPROCESSING['mean']).view(3, 1, 1)
    std = torch.tensor(PREPROCESSING['std']).view(3, 1, 1)
    return (tensor-mean)/std


def prepare(bundle_path, policy_path, bundle_hash, loader_path=DEFAULT_LOADER, batch_size=32):
    if type(batch_size) is not int or not 1 <= batch_size <= 128:
        raise ValueError('Batch size must be 1..128')
    bundle_path, policy_path = host_path(bundle_path).resolve(), host_path(policy_path).resolve()
    loader_path = host_path(loader_path).resolve()
    output = bundle_path.with_name(SIDECAR)
    if output.exists():
        raise ValueError('Existing appearance sidecar must not be overwritten')
    if digest(bundle_path) != bundle_hash:
        raise ValueError('Explicit bundle SHA-256 mismatch')
    policy_hash, producer_hash = digest(policy_path), digest(__file__)
    # Authorization and exact bundle/policy checks precede every image read.
    bundle = load_bundle(bundle_path, policy_path)
    if digest(loader_path) != MODEL_CONTRACT['loader_sha256']:
        raise ValueError('Frozen OSNet loader SHA-256 mismatch')
    if digest(loader_path.with_name('osnet.py')) != MODEL_CONTRACT['source_sha256']:
        raise ValueError('Frozen OSNet architecture SHA-256 mismatch')
    provenance_path = loader_path.with_name('provenance.json')
    provenance_hash, provenance = digest(provenance_path), read_json(provenance_path)
    weights = [row for row in provenance['artifacts'] if row['path'].endswith('.pth')]
    if len(weights) != 1 or weights[0]['sha256'] != MODEL_CONTRACT['weights_sha256']:
        raise ValueError('Frozen OSNet weights contract mismatch')
    spec = importlib.util.spec_from_file_location('frozen_annotation_osnet', loader_path)
    loader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loader)
    import numpy as np
    import torch
    from PIL import Image, __version__ as pillow_version
    from torch.nn import functional as F

    torch.set_num_threads(2)
    torch.manual_seed(0)
    model, loaded_weights = loader.load_model(provenance)
    if loaded_weights['sha256'] != MODEL_CONTRACT['weights_sha256']:
        raise ValueError('Loaded model identity mismatch')
    embeddings, pending, keys = {}, [], []

    def flush():
        if not pending:
            return
        features = model(torch.stack(pending))
        if list(features.shape) != [len(pending), 512] or not bool(torch.isfinite(features).all()):
            raise ValueError('OSNet output must be finite [N,512]')
        if not bool((torch.linalg.vector_norm(features, dim=1) > 0).all()):
            raise ValueError('OSNet produced a zero embedding')
        for key, vector in zip(keys, F.normalize(features, p=2, dim=1)):
            if key in embeddings:
                raise ValueError('Duplicate bundle detection key')
            embeddings[key] = vector.cpu().tolist()
        print(json.dumps(dict(event='annotation_appearance_batch', count=len(keys), total=len(embeddings))), flush=True)
        pending.clear()
        keys.clear()

    with torch.inference_mode():
        for frame in bundle['frames']:
            if not frame['detections']:
                continue
            image_path = (bundle_path.parent/frame['image']).resolve()
            if not image_path.is_relative_to(bundle_path.parent) or digest(image_path) != frame['image_sha256']:
                raise ValueError('Authorized preview identity changed')
            with Image.open(image_path) as image:
                if image.size != (bundle['width'], bundle['height']):
                    raise ValueError('Preview dimensions differ from bundle coordinates')
                for detection in frame['detections']:
                    gt.validate_box(bundle, detection['bbox'])
                    pending.append(image_tensor(image, detection['bbox']))
                    keys.append(detection_key(frame['index'], detection['id']))
                    if len(pending) == batch_size:
                        flush()
        flush()
    if not embeddings:
        raise ValueError('Bundle has no detection features')
    if digest(bundle_path) != bundle_hash or digest(policy_path) != policy_hash or digest(__file__) != producer_hash:
        raise ValueError('Bundle, policy or producer changed during inference')
    if digest(loader_path) != MODEL_CONTRACT['loader_sha256'] or digest(provenance_path) != provenance_hash:
        raise ValueError('OSNet provenance changed during inference')
    value = dict(schema=SCHEMA, purpose=PURPOSE, bundle_sha256=bundle_hash,
                 asset_id=bundle['asset_id'], source_sha256=bundle['source_sha256'],
                 policy_sha256=policy_hash, producer_sha256=producer_hash, provenance_sha256=provenance_hash,
                 model=dict(MODEL_CONTRACT), preprocessing=dict(PREPROCESSING), parameters=dict(PARAMETERS),
                 runtime=dict(executable=sys.executable, python=platform.python_version(), torch=torch.__version__,
                              numpy=np.__version__, pillow=pillow_version, provider='PyTorch CPU', threads=2, seed=0),
                 scope=dict(annotation_only=True, formal_tracker_input=False, human_truth_used=False,
                            local_media_uploaded=False, new_images_saved=False, source_video_copied=False,
                            crop_note='Detection BBOX crops from authorized preview JPEGs; not the formal body-crop baseline'),
                 embeddings=embeddings)
    save_json_new(output, value)
    checked = load_appearance(bundle_path, bundle_hash)
    print(json.dumps(dict(event='annotation_appearance_complete', output=str(output), sha256=digest(output),
                          detections=len(checked['embeddings']), dimension=512)), flush=True)
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', required=True)
    parser.add_argument('--policy', required=True)
    parser.add_argument('--bundle-sha256', required=True)
    parser.add_argument('--loader', default=str(DEFAULT_LOADER))
    parser.add_argument('--batch-size', type=int, default=32)
    args = parser.parse_args()
    prepare(args.bundle, args.policy, args.bundle_sha256, args.loader, args.batch_size)
