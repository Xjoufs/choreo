import copy
import json
import tempfile
import tkinter as tk
import unittest
from pathlib import Path
from unittest.mock import patch

import ground_truth as gt
from annotate import AnnotationApp
from bundle_io import open_draft
from library import latest_annotation
from policy import digest, read_json
from test_gui import make_fixture


class ExportResumeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        bundle, policy = make_fixture(Path(temp.name))
        data = read_json(bundle)
        data['pilot_config'] = {'sampled_source_indices': [0, 1, 2, 3, 4], 'detector_hz': 10}
        bundle.write_text(json.dumps(data), encoding='utf-8')
        self.root = tk.Tk()
        self.root.withdraw()
        self.addCleanup(self.root.destroy)
        self.app = AnnotationApp(self.root, bundle, policy)
        self.addCleanup(self.app.frame_reader.close)
        self.app.expected_k.set('1')
        self.app.apply_k()
        self.app.setup_box([10, 10, 30, 80], 'd0')
        gt.assign_tracklet(self.app.session, 't1', 'target', 1)
        self.app.session['ignored_detections'] = [dict(frame_index=2, detection_id='low2')]
        self.app.session['gap_reviews'] = [dict(id='test-gap', dancer_id=1, start_frame=0,
                                               end_frame=4, midpoint_frame=2, checked=False)]
        self.app.dirty = True

    def exported(self):
        return next((self.app.bundle_path.parent/'user-annotations').glob('sampled-truth-*.json'))

    def test_export_then_reopen_preserves_candidates_without_confirming_them(self):
        a = self.app
        before = copy.deepcopy(a.session)
        a.export()
        resumed = open_draft(a.bundle, a.bundle_hash, latest_annotation(a.bundle_path))
        for field in ('truth', 'reviewed_frames', 'tracklets', 'gap_reviews', 'ignored_detections'):
            self.assertEqual(resumed[field], before[field], field)
        value = read_json(self.exported())
        self.assertEqual([len(f['truth']) for f in value['frames']], [1, 0, 0, 0, 0])
        self.assertEqual(value['status'], 'PENDING_HUMAN_CONFIRMATION')
        self.assertFalse(a.dirty)
        a.restore(self.exported())
        self.assertEqual(a.session['truth'], before['truth'])
        self.assertEqual(a.session['reviewed_frames'], [])

    def test_failed_draft_save_does_not_publish_a_lossy_export(self):
        with patch('annotate.save_draft', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.app.export()
        self.assertTrue(self.app.dirty)
        folder = self.app.bundle_path.parent/'user-annotations'
        self.assertEqual(list(folder.glob('sampled-truth-*.json')), [])

    def test_direct_companion_restore_does_not_regenerate_deleted_candidates(self):
        a = self.app
        a.session['truth'] = [r for r in a.session['truth'] if r['frame_index'] != 2]
        before = copy.deepcopy(a.session['truth'])
        a.export()
        export = self.exported()
        companion = export.with_name(read_json(export)['editable_draft']['file'])
        a.restore(companion)
        self.assertEqual(a.session['truth'], before)
        self.assertFalse(a.dirty)

    def test_ctrl_s_draft_restore_does_not_regenerate_deleted_candidates(self):
        a = self.app
        a.session['truth'] = [r for r in a.session['truth'] if r['frame_index'] != 2]
        before = copy.deepcopy(a.session['truth'])
        a.save()
        a.restore(latest_annotation(a.bundle_path))
        self.assertEqual(a.session['truth'], before)
        self.assertFalse(a.dirty)

    def test_missing_or_changed_companion_fails_closed(self):
        self.app.export()
        path = self.exported()
        value = read_json(path)
        self.assertIn('editable_draft', value)
        companion = path.with_name(value['editable_draft']['file'])
        original = companion.read_bytes()
        companion.write_bytes(original+b' ')
        with self.assertRaisesRegex(ValueError, '草稿'):
            open_draft(self.app.bundle, self.app.bundle_hash, path)
        companion.unlink()
        with self.assertRaisesRegex(ValueError, '草稿'):
            open_draft(self.app.bundle, self.app.bundle_hash, path)

    def test_companion_reference_cannot_escape_export_directory(self):
        self.app.export()
        path = self.exported()
        value = read_json(path)
        self.assertIn('editable_draft', value)
        for name in ('../outside.json', '..\\outside.json', str(path.resolve())):
            value['editable_draft'] = dict(file=name, sha256=digest(path))
            path.write_text(json.dumps(value), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, '草稿'):
                open_draft(self.app.bundle, self.app.bundle_hash, path)


if __name__ == '__main__':
    unittest.main()
