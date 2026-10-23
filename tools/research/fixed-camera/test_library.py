import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from policy import digest, read_json


class LibraryTests(unittest.TestCase):
    def test_saved_draft_after_freeze_resumes_without_replacing_formal_truth(self):
        from library import resume_annotation
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            folder = base/'studio-05-pilot'
            folder.mkdir()
            bundle = folder/'BUNDLE.json'
            bundle.write_text(json.dumps({'asset_id': 'studio-05', 'source_sha256': 'source'}))
            truth = base/'formal.json'
            truth.write_text('{}')
            original_hash = digest(truth)
            os.utime(truth, (200, 200))
            (base/'GROUND_TRUTH_REGISTRY.json').write_text(json.dumps({'formalTruth': {
                'studio-05': dict(path=str(truth), sha256=original_hash, status='ACCEPTED_FOR_BASELINE')}}))
            self.assertEqual(resume_annotation(bundle, base), truth)
            drafts = folder/'user-annotations'
            drafts.mkdir()
            draft = drafts/'draft.json'
            draft.write_text(json.dumps(dict(schema='fixed-camera-human-session-v1', status='DRAFT_NOT_GROUND_TRUTH',
                                             asset_id='studio-05', source_sha256='source', bundle_sha256=digest(bundle))))
            os.utime(draft, (100, 100))
            self.assertEqual(resume_annotation(bundle, base), truth)
            os.utime(draft, (300, 300))
            self.assertEqual(resume_annotation(bundle, base), draft)
            self.assertEqual(digest(truth), original_hash)

    def test_legacy_development_has_pinned_source_metadata_without_reclassifying(self):
        from policy import authorize_asset
        policy = read_json(Path(__file__).with_name('SUITE_POLICY.json'))
        for asset, k in [('case1', 4), ('case3', 5)]:
            row = authorize_asset(policy, asset, 'annotation')
            self.assertEqual(len(row['sourceSHA256']), 64)
            self.assertGreater(row['byteSize'], 0)
            self.assertEqual((row['width'], row['height'], row['declaredK']), (1920, 1080, k))
            legacy = next(r for r in policy['legacyPolicy']['cases'] if r['id'] == asset)
            self.assertNotIn('sourceSHA256', legacy)

    def test_catalog_is_policy_driven_and_defaults_to_first_unfinished(self):
        from library import catalog, recommended_asset
        policy = read_json(Path(__file__).with_name('SUITE_POLICY.json'))
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            frozen = base/'truth.json'
            frozen.write_text('{}')
            (base/'GROUND_TRUTH_REGISTRY.json').write_text(json.dumps({'formalTruth': {
                'studio-05': {'path': str(frozen), 'sha256': digest(frozen), 'status': 'ACCEPTED_FOR_BASELINE'}}}))
            rows = catalog(policy, base)
            self.assertEqual({r['id'] for r in rows}, set(policy['fixedCameraScope']['developmentIds']))
            self.assertEqual([r['id'] for r in rows[:7]], policy['annotation']['studioOrder'])
            self.assertEqual(recommended_asset(rows), 'studio-10')
            self.assertEqual(rows[0]['state'], 'frozen')
            policy['studioCases'].append(dict(id='studio-42', partition='development', declaredK=12))
            policy['fixedCameraScope']['developmentIds'].append('studio-42')
            policy['annotation']['allowedIds'].append('studio-42')
            self.assertIn('studio-42', [r['id'] for r in catalog(policy, base)])
            frozen.write_text('{"changed":true}')
            with self.assertRaisesRegex(ValueError, '正式真值'):
                catalog(policy, base)

    def test_command_template_reused_for_any_asset_with_no_cached_media(self):
        from library import candidate_command
        template = ['wsl', '-d', 'Ubuntu-24.04', '--', '/venv/bin/python', '/code/prepare_pilot.py',
                    'detect', '--policy', '/old/policy', '--asset', 'studio-05', '--output', '/old/output',
                    '--weights', '/frozen/model.pt']
        command = candidate_command(template, 'studio-42', 'C:/project/policy.json', 'C:/project/studio-42-pilot')
        self.assertEqual(command[:7], template[:7])
        self.assertEqual(command[command.index('--asset')+1], 'studio-42')
        self.assertEqual(command[command.index('--policy')+1], '/mnt/c/project/policy.json')
        self.assertEqual(command[command.index('--output')+1], '/mnt/c/project/studio-42-pilot')
        self.assertEqual(command[command.index('--weights')+1], '/frozen/model.pt')
        self.assertIn('--no-frame-cache', command)
        self.assertEqual(template[template.index('--asset')+1], 'studio-05')

    def test_prepare_refuses_sealed_before_any_media_or_process(self):
        from library import prepare_asset
        policy = read_json(Path(__file__).with_name('SUITE_POLICY.json'))
        with patch('library.read_json', return_value=policy), patch('library.run_command', side_effect=AssertionError('process launched')):
            for asset in ['studio-07', 'studio-12', 'studio-14', 'case2', 'unknown']:
                with self.assertRaises(ValueError):
                    prepare_asset('policy.json', 'unused', asset)

    def test_latest_draft_does_not_open_a_different_asset_or_demo(self):
        from library import latest_annotation
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bundle = root/'BUNDLE.json'
            bundle.write_text(json.dumps({'asset_id': 'studio-42', 'source_sha256': 'source'}))
            drafts = root/'user-annotations'
            drafts.mkdir()
            valid = dict(schema='fixed-camera-human-session-v1', asset_id='studio-42',
                         source_sha256='source', bundle_sha256=digest(bundle), status='DRAFT_NOT_GROUND_TRUTH')
            (drafts/'draft-1.json').write_text(json.dumps(valid))
            (drafts/'draft-2.json').write_text(json.dumps(dict(valid, asset_id='studio-05')))
            (drafts/'draft-3.json').write_text(json.dumps(dict(valid, status='DEMO_ONLY_DO_NOT_SCORE')))
            self.assertEqual(latest_annotation(bundle), drafts/'draft-1.json')


class LibraryWidgetTests(unittest.TestCase):
    def test_open_restores_new_saved_draft_instead_of_older_frozen_version(self):
        from launcher import LibraryApp
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            bundle = base/'BUNDLE.json'
            bundle.write_text(json.dumps({'asset_id':'studio-05', 'source_sha256':'source'}))
            frozen = base/'formal.json'
            frozen.write_text('{}')
            os.utime(frozen, (200, 200))
            (base/'GROUND_TRUTH_REGISTRY.json').write_text(json.dumps({'formalTruth': {
                'studio-05': dict(path=str(frozen), sha256=digest(frozen), status='ACCEPTED_FOR_BASELINE')}}))
            (base/'user-annotations').mkdir()
            draft = base/'user-annotations'/'draft.json'
            draft.write_text(json.dumps(dict(schema='fixed-camera-human-session-v1', status='DRAFT_NOT_GROUND_TRUTH',
                                             asset_id='studio-05', source_sha256='source', bundle_sha256=digest(bundle))))
            os.utime(draft, (300, 300))
            app = LibraryApp.__new__(LibraryApp)
            app.root, app.base, app.windows = MagicMock(), base, {}
            app.policy_path = Path(__file__).with_name('SUITE_POLICY.json')
            with patch('launcher.tk.Toplevel'), patch('launcher.AnnotationApp') as annotation:
                app.open_bundle('studio-05', bundle)
                annotation.return_value.restore.assert_called_once_with(draft)

    def test_native_selector_lists_development_default_10_and_rejects_foreign_result(self):
        import tkinter as tk
        from launcher import LibraryApp
        policy_path = Path(__file__).with_name('SUITE_POLICY.json')
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            truth = base/'truth.json'
            truth.write_text('{}')
            (base/'GROUND_TRUTH_REGISTRY.json').write_text(json.dumps({'formalTruth': {
                'studio-05': dict(path=str(truth), sha256=digest(truth), status='ACCEPTED_FOR_BASELINE')}}))
            root = tk.Tk()
            try:
                app = LibraryApp(root, policy_path, base)
                root.update()
                self.assertEqual(app.tree.selection(), ('studio-10',))
                self.assertEqual(set(app.tree.get_children()), set(read_json(policy_path)['fixedCameraScope']['developmentIds']))
                wrong = base/'BUNDLE.json'
                wrong.write_text(json.dumps(dict(asset_id='studio-05')))
                with self.assertRaisesRegex(ValueError, '另一段'):
                    app.open_bundle('studio-10', wrong)
                self.assertEqual(len(app.windows), 0)
                self.assertIsNotNone(root.bind('<Return>'))
                def descendants(widget):
                    for child in widget.winfo_children():
                        yield child
                        yield from descendants(child)
                shortcut = next(w for w in descendants(root) if hasattr(w, 'cget') and w.winfo_class() == 'TLabel'
                                and str(w.cget('text')).startswith('↑↓'))
                for size in ['1000x650', '800x500']:
                    root.geometry(size)
                    root.update()
                    self.assertTrue(shortcut.winfo_ismapped(), 'Shortcut/footer must remain visible')
                    self.assertLessEqual(shortcut.winfo_rooty()+shortcut.winfo_height(), root.winfo_rooty()+root.winfo_height())
            finally:
                root.destroy()


class SparseEntryTests(unittest.TestCase):
    def test_sparse_k_reads_declared_k_and_falls_back_to_none(self):
        from launcher import sparse_k
        policy = {'studioCases': [{'id': 'studio-06', 'declaredK': 12},
                                  {'id': 'studio-05', 'declaredK': None}]}
        self.assertEqual(sparse_k(policy, 'studio-06'), 12)
        self.assertIsNone(sparse_k(policy, 'studio-05'))
        self.assertIsNone(sparse_k(policy, 'missing'))

    def test_open_bundle_sparse_routes_with_policy_declared_k(self):
        from launcher import LibraryApp
        app = LibraryApp.__new__(LibraryApp)
        app.root, app.windows, app.sparse_windows = MagicMock(), {}, {}
        app.policy_path = Path(__file__).with_name('SUITE_POLICY.json')
        app.base = Path('.')
        with tempfile.TemporaryDirectory() as temp:
            bundle = Path(temp)/'BUNDLE.json'
            bundle.write_text(json.dumps({'asset_id': 'studio-06'}))
            with patch('launcher.tk.Toplevel'), patch('sparse_annotate.SparseAnnotationApp') as sparse:
                app.open_bundle('studio-06', bundle, sparse=True)
                self.assertEqual(sparse.call_args.kwargs['declared_k'], 12)
                self.assertEqual(len(app.windows), 0)
                self.assertIn('studio-06', app.sparse_windows)
