import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import bundle_io
from policy import authorize_asset, digest


class OnDemandTests(unittest.TestCase):
    def test_all_authorized_development_uses_same_reader_and_sealed_stays_closed(self):
        policy = json.loads(Path(__file__).with_name('SUITE_POLICY.json').read_text('utf-8'))
        self.assertEqual(authorize_asset(policy, 'studio-10', 'annotation')['id'], 'studio-10')
        self.assertEqual(authorize_asset(policy, 'studio-05', 'annotation')['id'], 'studio-05')
        for asset in policy['fixedCameraScope']['developmentIds']:
            self.assertEqual(authorize_asset(policy, asset, 'annotation')['id'], asset)
        for asset in ['studio-07', 'studio-09', 'studio-12', 'studio-13', 'studio-14']:
            with self.assertRaises(ValueError):
                authorize_asset(policy, asset, 'annotation')
        with self.assertRaisesRegex(ValueError, 'DENY_MEDIA_CONTENT_COPY'):
            authorize_asset(policy, 'studio-10', 'annotation', persist_frames=True)

    def test_source_frames_seek_in_memory_and_never_create_preview_files(self):
        self.assertTrue(callable(getattr(bundle_io, 'FrameReader', None)), 'Original-source frame reader is required')
        import cv2
        import numpy as np
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root/'synthetic.avi'
            writer = cv2.VideoWriter(str(source), cv2.VideoWriter_fourcc(*'MJPG'), 30, (32, 24))
            self.assertTrue(writer.isOpened())
            for i in range(9):
                writer.write(np.full((24, 32, 3), i*20, dtype=np.uint8))
            writer.release()
            policy = json.loads(Path(__file__).with_name('SUITE_POLICY.json').read_text('utf-8'))
            policy['annotation'].update(currentStudioId='studio-10', allowedIds=['studio-10'])
            row = next(r for r in policy['studioCases'] if r['id'] == 'studio-10')
            row.update(sourceSHA256=digest(source), byteSize=source.stat().st_size, width=32, height=24)
            inventory = root/'inventory.json'
            inventory.write_text(json.dumps({'files':[dict(id='studio-10', sha256=digest(source), sourcePath=str(source))]}))
            policy.update(studioInventoryPath=str(inventory), studioInventorySHA256=digest(inventory))
            p = root/'policy.json'
            p.write_bytes(json.dumps(policy, indent=2).encode('utf-8'))
            bundle = dict(schema='fixed-camera-pilot-v1', asset_id='studio-10', source_sha256=digest(source),
                          policy_sha256=digest(p), width=32, height=24, media_mode='original_on_demand',
                          frames=[dict(index=i, pts=i/30, detector_ran=i%3==0, detections=[]) for i in range(9)], tracklets=[])
            b = root/'BUNDLE.json'
            b.write_text(json.dumps(bundle))
            before = {str(f.relative_to(root)):digest(f) for f in root.rglob('*') if f.is_file()}
            reader = bundle_io.FrameReader(b, p)
            try:
                for i in [0, 6, 7, 2, 8]:
                    with reader.get(i) as image:
                        self.assertEqual(image.size, (32, 24))
                        self.assertLess(abs(np.asarray(image).mean()-20*i), 4)
                with self.assertRaises(ValueError):
                    reader.get(9)
            finally:
                reader.close()
            self.assertEqual({str(f.relative_to(root)):digest(f) for f in root.rglob('*') if f.is_file()}, before)
            pinned_policy = p.read_bytes()
            p.write_bytes(pinned_policy.replace(b'\n', b'\r\n'))
            self.assertNotEqual(digest(p), bundle['policy_sha256'])
            self.assertEqual(bundle_io.load_bundle(b, p), bundle)
            changed = json.loads(p.read_text('utf-8'))
            changed['annotation']['currentStudioId'] = 'studio-05'
            p.write_text(json.dumps(changed, indent=2))
            with self.assertRaisesRegex(ValueError, 'Bundle policy/schema mismatch'):
                bundle_io.load_bundle(b, p)
            p.write_bytes(pinned_policy)
            for key, value in [('source_path', str(source)), ('image', 'copy.jpg')]:
                bad = copy.deepcopy(bundle)
                if key == 'image':
                    bad['frames'][0][key] = value
                else:
                    bad[key] = value
                b.write_text(json.dumps(bad))
                with self.assertRaisesRegex(ValueError, 'Hash-only'):
                    bundle_io.load_bundle(b, p)
            bundle['asset_id'] = 'studio-07'
            b.write_text(json.dumps(bundle))
            with patch('cv2.VideoCapture', side_effect=AssertionError('sealed decoder opened')):
                with self.assertRaisesRegex(ValueError, 'DENY_SEALED'):
                    bundle_io.FrameReader(b, p)
