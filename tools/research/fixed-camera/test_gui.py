import json
import tempfile
import tkinter as tk
import unittest
from pathlib import Path
from PIL import Image

import ground_truth as gt
from policy import digest
from test_core import fixture
from bundle_io import load_bundle, save_draft, open_draft
from annotate import AnnotationApp


def make_fixture(root):
    policy = json.loads(Path(__file__).with_name('SUITE_POLICY.json').read_text('utf-8'))
    source = root/'synthetic-source.bin'
    source.write_bytes(b'synthetic fixture, not video')
    record = next(r for r in policy['studioCases'] if r['id'] == 'studio-05')
    record.update(sourcePath=str(source), sourceSHA256=digest(source), byteSize=source.stat().st_size)
    p = root/'POLICY.json'
    p.write_text(json.dumps(policy), encoding='utf-8')
    bundle = fixture()
    bundle.update(source_path=str(source), source_sha256=digest(source), policy_sha256=digest(p),
                  candidate_config={'confidence_floor':.001, 'max_det':300})
    for frame in bundle['frames']:
        image = root/frame['image']
        Image.new('RGB', (100,100), '#1e3548').save(image)
        frame['image_sha256'] = digest(image)
    b = root/'BUNDLE.json'
    b.write_text(json.dumps(bundle), encoding='utf-8')
    return b, p


class BundleTests(unittest.TestCase):
    def test_draft_roundtrip_and_foreign_bundle_refused(self):
        with tempfile.TemporaryDirectory() as temp:
            b,p = make_fixture(Path(temp))
            bundle = load_bundle(b,p)
            s = gt.new_session(bundle, digest(b))
            gt.set_setup_selection(s,1,[10,10,30,80],0)
            gt.label_detection(s,1,'low1','target',1)
            draft = Path(temp)/'draft.json'
            save_draft(s, draft)
            loaded = open_draft(bundle,digest(b),draft)
            self.assertEqual(s['truth'], loaded['truth'])
            self.assertEqual(s['frames'], loaded['frames'])
            with self.assertRaises(ValueError):
                open_draft(bundle,'other-hash',draft)

    def test_sealed_disguise_and_external_preview_refused(self):
        with tempfile.TemporaryDirectory() as temp:
            b,p = make_fixture(Path(temp))
            bundle = json.loads(b.read_text())
            bundle['asset_id'] = 'studio-02'
            b.write_text(json.dumps(bundle))
            with self.assertRaises(ValueError):
                load_bundle(b,p)
            bundle['asset_id'] = 'studio-05'
            bundle['frames'][0]['image'] = '../outside.jpg'
            b.write_text(json.dumps(bundle))
            with self.assertRaises(ValueError):
                load_bundle(b,p)


class WidgetTests(unittest.TestCase):
    def test_real_tk_candidates_manual_box_split_and_save_reopen(self):
        with tempfile.TemporaryDirectory() as temp:
            b,p = make_fixture(Path(temp))
            root = tk.Tk()
            try:
                app = AnnotationApp(root,b,p)
                root.update()
                self.assertEqual(app.detection_list.size(),2)
                app.dancer_id.set('1')
                app.selected_detection = 'd0'
                app.select_setup()
                self.assertEqual(app.current_truth()[0]['detection_id'],'d0')
                app.go(1)
                app.dancer_id.set('1')
                app.selected_detection = 'low1'
                app.assign_detection()
                self.assertEqual(app.current_truth()[0]['provenance'],'user_detection')
                app.manual_box([50,20,70,90])
                self.assertEqual(app.current_truth()[0]['provenance'],'manual_box')
                app.dirty = False
                app.undo()
                self.assertTrue(app.dirty)
                self.assertEqual(app.current_truth()[0]['provenance'],'user_detection')
                app.selected_tracklet = 't1'
                app.go(4)
                self.assertEqual(round(app.timeline.get()),4)
                app.split()
                self.assertEqual(len(app.session['tracklets']),2)
                app.role.set('非跟踪对象（伴舞）')
                app.assign_track()
                self.assertIn('non_target',[r['role'] for r in app.current_truth()])
                with self.assertRaises(ValueError):
                    gt.export_truth(app.session)
                draft = Path(temp)/'widget-draft.json'
                save_draft(app.session,draft)
                restored = open_draft(app.bundle,app.bundle_hash,draft)
                self.assertEqual(restored['truth'],app.session['truth'])
                self.assertGreater(len(app.canvas.find_all()),1)
            finally:
                root.destroy()


if __name__ == '__main__':
    unittest.main()
