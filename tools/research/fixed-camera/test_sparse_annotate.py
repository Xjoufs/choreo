"""稀疏真值工具的合成夹具测试：不读真实视频、不需要 cv2。"""
import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path

import sparse_annotate as sa


def make_truth(k=3, setup=0.0, duration=20.0):
    return sa.new_truth('studio-XX', 'a' * 64, [1920, 1080], k, setup, duration, detection_hz=10)


class GridTests(unittest.TestCase):
    def test_grid_starts_at_setup_and_uses_five_seconds(self):
        self.assertEqual(sa.grid_pts(0.0, 12.0), [0.0, 5.0, 10.0, 12.0])
        self.assertEqual(sa.grid_pts(1.5, 7.5), [1.5, 6.5, 7.5])

    def test_grid_rejects_bad_input(self):
        with self.assertRaises(ValueError):
            sa.grid_pts(5.0, 1.0)
        with self.assertRaises(ValueError):
            sa.grid_pts(0.0, 10.0, interval=0)

    def test_new_truth_marks_grid_origin_and_frame_index(self):
        truth = make_truth()
        self.assertEqual([row['origin'] for row in truth['checkpoints']], ['grid'] * 5)
        self.assertEqual([row['pts'] for row in truth['checkpoints']], [0.0, 5.0, 10.0, 15.0, 20.0])
        self.assertEqual(truth['checkpoints'][2]['source_frame_index'], 100)
        self.assertEqual(truth['review_status'], 'draft')
        self.assertIsNone(truth['formal_start_pts'])


class EventTests(unittest.TestCase):
    def test_event_adds_checkpoints_only_at_truth_event_bounds(self):
        truth = make_truth()
        before = len(truth['checkpoints'])
        sa.add_event(truth, 3.2, 8.4, 'crossing', [1, 2], note='交叉')
        added = [row for row in truth['checkpoints'] if row['origin'] == 'event']
        self.assertEqual([row['pts'] for row in added], [3.2, 8.4])
        self.assertEqual(len(truth['checkpoints']), before + 2)
        self.assertEqual(truth['events'][0]['event_id'], 'E001')
        self.assertEqual(truth['events'][0]['dancers'], ['1', '2'])

    def test_event_bounds_already_on_grid_do_not_duplicate(self):
        truth = make_truth()
        sa.add_event(truth, 5.0, 10.0, 'heavy_occlusion', [1])
        self.assertEqual(len([r for r in truth['checkpoints'] if r['origin'] == 'event']), 0)
        self.assertEqual(len(truth['checkpoints']), 5)

    def test_event_rejects_bad_type_and_order(self):
        truth = make_truth()
        with self.assertRaises(ValueError):
            sa.add_event(truth, 1.0, 2.0, 'not_a_type', [1])
        with self.assertRaises(ValueError):
            sa.add_event(truth, 4.0, 3.0, 'crossing', [1])

    def test_checkpoints_stay_sorted_after_event(self):
        truth = make_truth()
        sa.add_event(truth, 7.1, 12.9, 'floor_move', [2])
        pts = [row['pts'] for row in truth['checkpoints']]
        self.assertEqual(pts, sorted(pts))


class StateTests(unittest.TestCase):
    def test_visible_requires_point_and_stores_both_forms(self):
        truth = make_truth()
        entry = sa.set_dancer(truth, 5.0, 2, 'visible', [0.25, 0.5], [480, 540])
        self.assertEqual(entry['state'], 'visible')
        self.assertEqual(entry['point_xy_norm'], [0.25, 0.5])
        self.assertEqual(entry['point_xy_px'], [480.0, 540.0])
        self.assertEqual(truth['checkpoints'][1]['dancers']['2']['state'], 'visible')

    def test_non_visible_states_carry_no_point(self):
        truth = make_truth()
        for state in ('occluded', 'out_of_view', 'uncertain'):
            entry = sa.set_dancer(truth, 0.0, 1, state)
            self.assertIsNone(entry['point_xy_norm'])
            self.assertIsNone(entry['point_xy_px'])
        self.assertEqual(truth['checkpoints'][0]['dancers']['1']['state'], 'uncertain')

    def test_visible_without_point_is_rejected(self):
        truth = make_truth()
        with self.assertRaises(ValueError):
            sa.set_dancer(truth, 0.0, 1, 'visible')

    def test_point_on_non_visible_state_is_rejected(self):
        truth = make_truth()
        with self.assertRaises(ValueError):
            sa.set_dancer(truth, 0.0, 1, 'occluded', [0.1, 0.1], [1, 1])

    def test_point_outside_image_is_rejected(self):
        truth = make_truth()
        with self.assertRaises(ValueError):
            sa.set_dancer(truth, 0.0, 1, 'visible', [1.2, 0.5], [10, 10])

    def test_dancer_out_of_range_is_rejected(self):
        truth = make_truth(k=2)
        with self.assertRaises(ValueError):
            sa.set_dancer(truth, 0.0, 3, 'occluded')

    def test_unknown_checkpoint_is_rejected(self):
        truth = make_truth()
        with self.assertRaises(KeyError):
            sa.set_dancer(truth, 2.5, 1, 'occluded')


class ExportGateTests(unittest.TestCase):
    def test_incomplete_truth_reports_missing_dancers(self):
        truth = make_truth(k=2)
        sa.set_dancer(truth, 0.0, 1, 'visible', [0.5, 0.5], [10, 10])
        problems = sa.export_gate(truth)
        self.assertTrue(problems)
        self.assertIn('缺少主舞 2', problems[0])

    def test_complete_truth_passes_and_freezes(self):
        truth = make_truth(k=2, duration=5.0)
        for row in truth['checkpoints']:
            sa.set_dancer(truth, row['pts'], 1, 'visible', [0.4, 0.6], [768, 648])
            sa.set_dancer(truth, row['pts'], 2, 'occluded')
        self.assertEqual(sa.export_gate(truth), [])
        sa.freeze(truth)
        self.assertEqual(truth['review_status'], 'frozen')
        self.assertIn('frozen_at', truth['provenance'])

    def test_freeze_refuses_incomplete_truth(self):
        truth = make_truth(k=2, duration=5.0)
        with self.assertRaises(ValueError):
            sa.freeze(truth)
        self.assertEqual(truth['review_status'], 'draft')


class PersistenceTests(unittest.TestCase):
    def test_save_and_reopen_round_trip(self):
        truth = make_truth(k=2, duration=5.0)
        sa.set_dancer(truth, 0.0, 1, 'visible', [0.4, 0.6], [768, 648])
        sa.set_dancer(truth, 0.0, 2, 'uncertain')
        sa.add_event(truth, 1.0, 2.0, 'crossing', [1, 2])
        sa.add_non_target(truth, 0.0, 'bystander', [0.1, 0.2], [192, 216])
        with tempfile.TemporaryDirectory() as tmp:
            path = sa.save(truth, Path(tmp) / 'truth.json')
            again = sa.load(path)
        self.assertEqual(again['schema'], sa.SCHEMA)
        self.assertEqual(again['checkpoints'], truth['checkpoints'])
        self.assertEqual(again['events'], truth['events'])
        self.assertEqual(again['non_targets'], truth['non_targets'])

    def test_load_rejects_foreign_schema(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'bad.json'
            path.write_text(json.dumps({'schema': 'something-else'}), encoding='utf-8')
            with self.assertRaises(ValueError):
                sa.load(path)

    def test_draft_merge_keeps_annotated_states(self):
        truth = make_truth(k=2)
        sa.set_dancer(truth, 5.0, 1, 'visible', [0.3, 0.3], [5, 5])
        merged = sa.merge_into_truth_draft(make_truth(k=2), truth)
        self.assertEqual(merged['checkpoints'][1]['dancers']['1']['state'], 'visible')
        self.assertEqual(len(merged['checkpoints'][0]['dancers']), 0)


class NonTargetTests(unittest.TestCase):
    def test_non_target_point_is_recorded_with_checkpoint_link(self):
        truth = make_truth()
        entry = sa.add_non_target(truth, 5.0, 'mirror', [0.2, 0.8], [384, 864])
        self.assertEqual(entry['pts'], 5.0)
        self.assertEqual(entry['source_frame_index'], 50)
        self.assertEqual(truth['non_targets'][0]['label'], 'mirror')


class BundleArgsTests(unittest.TestCase):
    def bundle(self, **extra):
        base = {'asset_id': 'studio-06', 'width': 1920, 'height': 1080,
                'frames': [{'pts': 0.0}, {'pts': 100.0}, {'pts': 198.999}]}
        base.update(extra)
        return base

    def test_requires_k_when_bundle_lacks_it(self):
        with self.assertRaises(ValueError):
            sa.bundle_grid_args(self.bundle())

    def test_uses_explicit_k_and_frame_derived_duration(self):
        k, setup, duration = sa.bundle_grid_args(self.bundle(), declared_k=12)
        self.assertEqual(k, 12)
        self.assertEqual(setup, 0.0)
        self.assertAlmostEqual(duration, 198.999)

    def test_prefers_explicit_duration_and_setup(self):
        k, setup, duration = sa.bundle_grid_args(
            self.bundle(duration_pts=150.0, declaredDancers=5, setup_pts=2.5))
        self.assertEqual(k, 5)
        self.assertEqual(setup, 2.5)
        self.assertEqual(duration, 150.0)

    def test_rejects_zero_length_bundle(self):
        with self.assertRaises(ValueError):
            sa.bundle_grid_args({'frames': [{'pts': 5.0}]}, declared_k=4)


class ReferenceStripTests(unittest.TestCase):
    def image(self):
        from PIL import Image
        return Image.new('RGB', (100, 100), (10, 20, 30))

    def test_crop_box_is_square_and_clamped(self):
        self.assertEqual(sa.crop_box([50, 50], [100, 100], half_w=10, half_h=10, lift=0), (40, 40, 60, 60))
        self.assertEqual(sa.crop_box([2, 98], [100, 100], half_w=10, half_h=10, lift=0), (0, 88, 12, 100))

    def test_crop_box_rejects_point_outside(self):
        with self.assertRaises(ValueError):
            sa.crop_box([-50, -50], [100, 100], half_w=10, half_h=10, lift=0)

    def test_crop_reference_size_matches_box(self):
        crop = sa.crop_reference(self.image(), [50, 50], half_w=10, half_h=10, lift=0)
        self.assertEqual(crop.size, (20, 20))

    def test_build_strip_keeps_only_visible_and_sorts(self):
        truth = make_truth(k=3, duration=5.0)
        sa.set_dancer(truth, 0.0, 1, 'visible', [0.5, 0.5], [50, 50])
        sa.set_dancer(truth, 0.0, 3, 'visible', [0.3, 0.3], [30, 30])
        sa.set_dancer(truth, 0.0, 2, 'occluded')
        strip = sa.build_reference_strip(self.image(), truth['checkpoints'][0], half_w=10, half_h=10, lift=0)
        self.assertEqual(sorted(strip), [1, 3])
        self.assertEqual(strip[1].size, (20, 20))

    def test_strip_highlight_returns_none_when_missing(self):
        truth = make_truth(k=2, duration=5.0)
        sa.set_dancer(truth, 0.0, 1, 'visible', [0.5, 0.5], [50, 50])
        strip = sa.build_reference_strip(self.image(), truth['checkpoints'][0], half_w=10, half_h=10, lift=0)
        self.assertEqual(sa.strip_highlight(1, strip), 1)
        self.assertIsNone(sa.strip_highlight(2, strip))


class GhostTests(unittest.TestCase):
    def test_ghosts_only_visible_points(self):
        truth = make_truth(k=3, duration=5.0)
        sa.set_dancer(truth, 0.0, 1, 'visible', [0.2, 0.3], [20, 30])
        sa.set_dancer(truth, 0.0, 2, 'out_of_view')
        sa.set_dancer(truth, 0.0, 3, 'visible', [0.6, 0.7], [60, 70])
        ghosts = sa.ghost_points(truth['checkpoints'][0])
        self.assertEqual(ghosts, [(1, [0.2, 0.3]), (3, [0.6, 0.7])])

    def test_ghosts_empty_without_previous(self):
        self.assertEqual(sa.ghost_points(None), [])

    def test_ghost_fill_highlights_current(self):
        self.assertEqual(sa.ghost_fill(2, 2), '#8fd7ff')
        self.assertEqual(sa.ghost_fill(1, 2), '#5a6b78')


class DisplaySizeTests(unittest.TestCase):
    """回归：winfo_width() 在窗口映射前返回 1，直接乘比例会得 0 让 PIL 报错。"""

    def test_unmapped_canvas_falls_back_to_configured_width(self):
        self.assertEqual(sa.display_size(1, 1204, 2560, 1440), (1204, 677))

    def test_both_unknown_falls_back_to_capped_image_width(self):
        self.assertEqual(sa.display_size(1, 1, 2560, 1440), (1200, 675))

    def test_never_returns_zero_height(self):
        for canvas in (0, 1, 2, 800):
            width, height = sa.display_size(canvas, 0, 1920, 1080)
            self.assertGreater(width, 0)
            self.assertGreater(height, 0)

    def test_mapped_canvas_is_used_as_is(self):
        self.assertEqual(sa.display_size(900, 1200, 1920, 1080), (900, 506))


class UndoTests(unittest.TestCase):
    def test_clear_dancer_removes_only_that_entry(self):
        truth = make_truth(k=2, duration=5.0)
        sa.set_dancer(truth, 0.0, 1, 'visible', [0.5, 0.5], [50, 100])
        sa.set_dancer(truth, 0.0, 2, 'occluded')
        removed = sa.clear_dancer(truth, 0.0, '1')
        self.assertEqual(removed['state'], 'visible')
        self.assertIn('2', truth['checkpoints'][0]['dancers'])
        self.assertNotIn('1', truth['checkpoints'][0]['dancers'])

    def test_clear_dancer_on_missing_entry_returns_none(self):
        truth = make_truth(k=2, duration=5.0)
        self.assertIsNone(sa.clear_dancer(truth, 0.0, '1'))


class ClearSelectedTests(unittest.TestCase):
    """Delete 清空：先按数字键选编号，再清掉该编号在本检查点的状态。"""

    def test_clear_only_matching_entries_in_history(self):
        history = [(0.0, 1), (5.0, 1), (0.0, 2), (0.0, 1)]
        self.assertEqual(sa.clear_history_for(history, 0.0, 1), [(5.0, 1), (0.0, 2)])
        self.assertEqual(sa.clear_history_for(history, 5.0, 2), history)

    def test_clear_then_repoint_same_number(self):
        truth = make_truth(k=3, duration=5.0)
        sa.set_dancer(truth, 0.0, 2, 'visible', [0.4, 0.5], [40, 50])
        sa.set_dancer(truth, 0.0, 3, 'occluded')
        removed = sa.clear_dancer(truth, 0.0, '2')
        self.assertEqual(removed['state'], 'visible')
        self.assertEqual(sorted(truth['checkpoints'][0]['dancers']), ['3'])
        sa.set_dancer(truth, 0.0, 2, 'visible', [0.6, 0.5], [60, 50])
        self.assertEqual(truth['checkpoints'][0]['dancers']['2']['point_xy_norm'], [0.6, 0.5])

    def test_clear_history_keeps_other_checkpoints(self):
        history = [(0.0, 3), (5.0, 3), (10.0, 3)]
        self.assertEqual(sa.clear_history_for(history, 5.0, 3), [(0.0, 3), (10.0, 3)])

    def stub_app(self, truth):
        app = sa.SparseAnnotationApp.__new__(sa.SparseAnnotationApp)
        app.truth, app.index, app.dancer = truth, 0, 2
        app.history = [(0.0, 2), (0.0, 3)]
        app.said, app.rendered, app.saved = [], 0, 0
        app.say = lambda text, colour='#166534': app.said.append(text)
        app.render = lambda: setattr(app, 'rendered', app.rendered + 1)
        app.autosave = lambda: setattr(app, 'saved', app.saved + 1)
        return app

    def test_clear_selected_drops_only_that_number(self):
        truth = make_truth(k=4, duration=5.0)
        sa.set_dancer(truth, 0.0, 2, 'visible', [0.4, 0.5], [40, 50])
        sa.set_dancer(truth, 0.0, 3, 'occluded')
        app = self.stub_app(truth)
        app.clear_selected()
        self.assertNotIn('2', truth['checkpoints'][0]['dancers'])
        self.assertIn('3', truth['checkpoints'][0]['dancers'])
        self.assertEqual(app.history, [(0.0, 3)])
        self.assertEqual((app.rendered, app.saved), (1, 1))
        self.assertIn('已清空 2 号', app.said[0])

    def test_undo_after_remark_restores_previous_state(self):
        """已标 visible 的格子改标遮挡后 Ctrl+Z，应回到原 visible 点，而不是整格删掉。"""
        truth = make_truth(k=4, duration=5.0)
        sa.set_dancer(truth, 0.0, 2, 'visible', [0.4, 0.5], [40, 50])
        app = self.stub_app(truth)
        app.history = [(0.0, 2)]
        app.mark('occluded')
        self.assertEqual(truth['checkpoints'][0]['dancers']['2']['state'], 'occluded')
        app.undo()
        entry = truth['checkpoints'][0]['dancers'].get('2')
        self.assertIsNotNone(entry)
        self.assertEqual(entry['state'], 'visible')
        self.assertEqual(entry['point_xy_norm'], [0.4, 0.5])
        app.undo()
        self.assertNotIn('2', truth['checkpoints'][0]['dancers'])

    def test_export_writes_under_repo_root_and_archives_previous_export(self):
        truth = make_truth(k=1, duration=5.0)
        for row in truth['checkpoints']:
            sa.set_dancer(truth, row['pts'], 1, 'occluded')
        with tempfile.TemporaryDirectory() as repo, tempfile.TemporaryDirectory() as elsewhere:
            previous_cwd = os.getcwd()
            os.chdir(elsewhere)
            try:
                app = self.stub_app(truth)
                app.repo_root = Path(repo)
                target = Path(repo) / 'studio-XX.identity-truth.sparse.json'
                target.write_text('{"old": true}\n', encoding='utf-8')
                path = app.export()
            finally:
                os.chdir(previous_cwd)
            self.assertEqual(Path(path).resolve(), target.resolve())
            self.assertEqual(sa.load(target)['review_status'], 'frozen')
            self.assertEqual(os.listdir(elsewhere), [])
            archived = list((Path(repo) / sa.ARCHIVE_RELATIVE).glob('studio-XX.identity-truth.sparse.*.json'))
            self.assertEqual(len(archived), 1)
            self.assertEqual(archived[0].read_text(encoding='utf-8'), '{"old": true}\n')
            self.assertFalse(target.with_name(target.name + '.tmp').exists())

    def test_clear_selected_on_empty_number_does_not_touch_disk(self):
        truth = make_truth(k=4, duration=5.0)
        app = self.stub_app(truth)
        app.clear_selected()
        self.assertEqual(truth['checkpoints'][0]['dancers'], {})
        self.assertEqual((app.rendered, app.saved), (0, 0))
        self.assertIn('还没有标注', app.said[0])


class ReferenceTests(unittest.TestCase):
    def dense(self):
        return {'frames': [
            {'pts': 0.0, 'truth': [
                {'role': 'target', 'dancer_id': 2, 'bbox': [20, 20, 40, 40], 'visibility': 'visible'},
                {'role': 'target', 'dancer_id': 1, 'bbox': [0, 0, 10, 10], 'visibility': 'visible'},
                {'role': 'target', 'dancer_id': 3, 'bbox': [50, 50, 60, 60], 'visibility': 'occluded'},
                {'role': 'non_target', 'dancer_id': None, 'bbox': [70, 70, 80, 80], 'visibility': 'visible'},
            ]},
            {'pts': 5.0, 'truth': [
                {'role': 'target', 'dancer_id': 1, 'bbox': [1, 1, 11, 11], 'visibility': 'visible'},
            ]},
        ]}

    def test_reference_boxes_sorted_and_visible_only(self):
        self.assertEqual(sa.reference_boxes(self.dense(), 0.0),
                         [(1, [0, 0, 10, 10]), (2, [20, 20, 40, 40])])

    def test_reference_boxes_uses_nearest_frame(self):
        self.assertEqual(sa.reference_boxes(self.dense(), 4.6), [(1, [1, 1, 11, 11])])

    def test_reference_boxes_empty_without_frames(self):
        self.assertEqual(sa.reference_boxes({'frames': []}, 0.0), [])

    def test_loader_returns_none_when_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(sa.load_reference_dense(tmp, 'studio-06'))

    def test_loader_finds_bundled_frozen_truth(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'tools' / 'research' / 'fixed-camera' / 'ground-truth'
            target.mkdir(parents=True)
            (target / 'studio-05.truth-10hz.frozen.json').write_text(
                json.dumps(self.dense()), encoding='utf-8')
            found = sa.load_reference_dense(tmp, 'studio-05')
        self.assertIsNotNone(found)
        self.assertTrue(found['path'].endswith('studio-05.truth-10hz.frozen.json'))
        self.assertEqual(sa.reference_boxes(found['data'], 0.0)[0][0], 1)

    def test_loader_ignores_unreadable_and_foreign_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / 'tools' / 'research' / 'fixed-camera' / 'ground-truth'
            target.mkdir(parents=True)
            (target / 'studio-05.truth-bad.frozen.json').write_text('{not json', encoding='utf-8')
            (target / 'other.json').write_text(json.dumps(self.dense()), encoding='utf-8')
            self.assertIsNone(sa.load_reference_dense(tmp, 'studio-05'))


class AnchorSuggestionTests(unittest.TestCase):
    def frames(self, spec):
        return {index: [{'bbox': box, 'score': score} for box, score in rows] for index, rows in spec.items()}

    def checkpoints(self, pts_list, hz=10):
        return [{'pts': pts, 'source_frame_index': int(round(pts * hz))} for pts in pts_list]

    def test_nms_suppresses_duplicates_by_score(self):
        rows = [{'bbox': [0, 0, 10, 10], 'score': 0.9},
                {'bbox': [1, 1, 11, 11], 'score': 0.4},
                {'bbox': [50, 50, 60, 60], 'score': 0.8}]
        self.assertEqual(sa.nms_boxes(rows), [[0, 0, 10, 10], [50, 50, 60, 60]])

    def test_suggest_prefers_expected_count_and_low_overlap(self):
        frames = self.frames({
            0: [([0, 0, 10, 10], 0.9), ([1, 1, 11, 11], 0.8)],          # NMS 后 1 人
            100: [([0, 0, 10, 10], 0.9), ([5, 5, 15, 15], 0.8),          # NMS 后 1 人且重叠
                  ([100, 100, 110, 110], 0.7)],
            200: [([0, 0, 10, 10], 0.9), ([100, 100, 110, 110], 0.8)],   # 2 人、不重叠
        })
        suggestion = sa.suggest_anchor(self.checkpoints([0.0, 10.0, 20.0]), frames, 2)
        self.assertEqual(suggestion['index'], 2)
        self.assertEqual(suggestion['count'], 2)
        self.assertEqual(suggestion['raw_count'], 2)

    def test_suggest_returns_none_without_detections(self):
        self.assertIsNone(sa.suggest_anchor(self.checkpoints([0.0]), {}, 12))

    def test_suggest_skips_empty_frames(self):
        frames = self.frames({0: [], 100: [([0, 0, 10, 10], 0.9)]})
        suggestion = sa.suggest_anchor(self.checkpoints([0.0, 10.0]), frames, 1)
        self.assertEqual(suggestion['index'], 1)

    def test_detections_by_frame_keeps_scores(self):
        bundle = {'frames': [{'index': 7, 'detections': [
            {'bbox': [0, 0, 10, 10], 'score': 0.5}, {'id': 'x'}]}]}
        table = sa.detections_by_frame(bundle)
        self.assertEqual(table[7][0]['score'], 0.5)
        self.assertEqual(len(table[7]), 1)


class ProvenanceTests(unittest.TestCase):
    def test_bundle_provenance_records_resolved_path_and_sha256(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'BUNDLE.json'
            payload = b'{"schema":"fixture","asset_id":"studio-06"}'
            path.write_bytes(payload)
            provenance = sa.bundle_provenance(path)
            self.assertEqual(provenance['bundle_path'], str(path.resolve()))
            self.assertEqual(provenance['bundle_sha256'], hashlib.sha256(payload).hexdigest())

    def test_anchor_source_marks_suggested_only_for_suggestion_index(self):
        suggestion = {'index': 3}
        self.assertEqual(sa.anchor_source_for(suggestion, 3), 'suggested')
        self.assertEqual(sa.anchor_source_for(suggestion, 2), 'user')
        self.assertEqual(sa.anchor_source_for(None, 0), 'user')


if __name__ == '__main__':
    unittest.main()


class FpsTests(unittest.TestCase):
    """回归：帧号必须按视频 fps 算；按 10 Hz 算会让 pts=110 显示成 36.7 秒那一帧。"""

    def test_bundle_fps_from_frames(self):
        bundle = {'frames': [{'index': 0, 'pts': 0.0}, {'index': 5964, 'pts': 198.999}]}
        self.assertAlmostEqual(sa.bundle_fps(bundle), 29.97, places=2)

    def test_bundle_fps_rejects_bad_bundle(self):
        with self.assertRaises(ValueError):
            sa.bundle_fps({'frames': [{'index': 0, 'pts': 0.0}]})

    def test_frame_index_uses_video_fps_not_detection_hz(self):
        self.assertEqual(sa.frame_index_for_pts(110.0, 30.0), 3300)
        self.assertNotEqual(sa.frame_index_for_pts(110.0, 10.0), 3300)

    def test_new_truth_uses_video_fps_for_indices(self):
        truth = sa.new_truth('studio-06', 'd' * 64, [1920, 1080], 12, 0.0, 20.0,
                             detection_hz=10, video_fps=30.0)
        self.assertEqual(truth['video_fps'], 30.0)
        self.assertEqual(truth['checkpoints'][2]['source_frame_index'], 300)

    def test_migrate_fixes_old_ten_hz_indices(self):
        truth = make_truth(k=2, duration=10.0)
        self.assertEqual(truth['checkpoints'][1]['source_frame_index'], 50)
        changed = sa.migrate_frame_indices(truth, 30.0)
        self.assertEqual(changed, 2)
        self.assertEqual(truth['checkpoints'][1]['source_frame_index'], 150)
        self.assertEqual(truth['provenance']['frame_index_recomputed'], changed)

    def test_migrate_clears_points_sitting_on_the_wrong_frame(self):
        truth = make_truth(k=1, duration=5.0)
        sa.set_dancer(truth, 0.0, 1, 'visible', [0.5, 0.5], [960.0, 540.0])
        sa.set_dancer(truth, 5.0, 1, 'visible', [0.4, 0.6], [768.0, 648.0])
        changed = sa.migrate_frame_indices(truth, 30.0)
        self.assertEqual(changed, 1)
        self.assertEqual(truth['checkpoints'][0]['dancers']['1']['state'], 'visible')
        self.assertEqual(truth['checkpoints'][1]['dancers'], {})
        self.assertEqual(truth['provenance']['frame_index_recomputed_cleared'], 1)

    def test_migrate_keeps_points_whose_frame_did_not_change(self):
        truth = sa.new_truth('studio-06', 'd' * 64, [1920, 1080], 1, 0.0, 5.0,
                             detection_hz=10, video_fps=30.0)
        sa.set_dancer(truth, 0.0, 1, 'visible', [0.5, 0.5], [960.0, 540.0])
        changed = sa.migrate_frame_indices(truth, 30.0)
        self.assertEqual(changed, 0)
        self.assertNotIn('frame_index_recomputed_cleared', truth['provenance'])
        self.assertEqual(truth['checkpoints'][0]['dancers']['1']['state'], 'visible')


class CarryTests(unittest.TestCase):
    """「沿用虚影」：坐标只能来自用户上一检查点的点击，检测框只作闸门。"""

    def previous(self, norm=(0.5, 0.5), state='visible'):
        return {'dancers': {'1': {'state': state,
                                  'point_xy_norm': list(norm) if state == 'visible' else None,
                                  'point_xy_px': [norm[0] * 1920, norm[1] * 1080] if state == 'visible' else None}}}

    def test_bbox_values_accepts_string_and_list(self):
        self.assertEqual(sa.bbox_values('10 20 30 40'), [10.0, 20.0, 30.0, 40.0])
        self.assertEqual(sa.bbox_values([10, 20, 30, 40]), [10.0, 20.0, 30.0, 40.0])
        with self.assertRaises(ValueError):
            sa.bbox_values('10 20 30')

    def test_carried_point_requires_previous_visible_point(self):
        self.assertIsNone(sa.carried_point(None, 1, [[0.0, 0.0, 1.0, 1.0]]))
        self.assertIsNone(sa.carried_point(self.previous(state='occluded'), 1, [[0.0, 0.0, 1.0, 1.0]]))
        self.assertIsNone(sa.carried_point(self.previous(), 2, [[0.0, 0.0, 1.0, 1.0]]))

    def test_carried_point_requires_box_containment(self):
        inside = [[0.4, 0.4, 0.6, 0.6]]
        outside = [[0.0, 0.0, 0.2, 0.2]]
        self.assertEqual(sa.carried_point(self.previous(), 1, inside), [0.5, 0.5])
        self.assertIsNone(sa.carried_point(self.previous(), 1, outside))
        self.assertIsNone(sa.carried_point(self.previous(), 1, []))

    def test_carried_point_edge_counts_as_inside(self):
        self.assertEqual(sa.carried_point(self.previous((0.5, 0.5)), 1, [[0.5, 0.5, 0.9, 0.9]]), [0.5, 0.5])


class AutoAdvanceTests(unittest.TestCase):
    """点满 K 人自动跳下一检查点（纯显示层，不改 schema）。"""

    def test_checkpoint_complete_counts_every_state(self):
        row = {'dancers': {'1': {'state': 'visible'}, '2': {'state': 'occluded'}}}
        self.assertTrue(sa.checkpoint_complete(row, 2))
        self.assertFalse(sa.checkpoint_complete(row, 3))
        self.assertFalse(sa.checkpoint_complete({'dancers': {}}, 1))


class DraftAutosaveTests(unittest.TestCase):
    """草稿自动保存：原子写、首次覆盖前归档、身份校验、重开恢复（2026-10-26 00:35 决策）。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.archive = self.root / 'archive'

    def tearDown(self):
        self._tmp.cleanup()

    def bundle(self, sha='a' * 64):
        return {'asset_id': 'studio-XX', 'source_sha256': sha, 'hz': 10, 'fps': 30.0,
                'width': 1920, 'height': 1080}

    def draft(self):
        return sa.sparse_draft_path(self.root, 'studio-XX')

    def labeled(self, dancer=1, point=(0.5, 0.5)):
        truth = make_truth()
        sa.set_dancer(truth, 0.0, dancer, 'visible', list(point),
                      [point[0] * 1920, point[1] * 1080])
        return truth

    def test_save_atomic_leaves_no_temp_file(self):
        path = self.draft()
        sa.save_atomic(make_truth(), path)
        self.assertEqual([item.name for item in self.root.iterdir()], [path.name])
        self.assertEqual(sa.load(path)['schema'], sa.SCHEMA)

    def test_resume_restores_labeled_checkpoints(self):
        sa.save_atomic(self.labeled(), self.draft())
        truth, path, renamed, _recomputed = sa.resume_sparse_draft(self.bundle(), self.root, fps=30.0)
        self.assertIsNone(renamed)
        self.assertEqual(path, self.draft())
        self.assertEqual(len(truth['checkpoints']), 5)
        self.assertEqual(truth['checkpoints'][0]['dancers']['1']['state'], 'visible')

    def test_resume_renames_mismatched_source(self):
        sa.save_atomic(self.labeled(), self.draft())
        truth, path, renamed, _recomputed = sa.resume_sparse_draft(
            self.bundle(sha='b' * 64), self.root, fps=30.0)
        self.assertIsNone(truth)
        self.assertIsNotNone(renamed)
        self.assertTrue(renamed.exists())
        self.assertIn('.mismatch-', renamed.name)
        self.assertFalse(path.exists())
        self.assertFalse(self.draft().exists())

    def test_resume_skips_bundles_without_source_sha(self):
        sa.save_atomic(self.labeled(), self.draft())
        truth, _path, renamed, _recomputed = sa.resume_sparse_draft(
            {'asset_id': 'studio-XX'}, self.root, fps=30.0)
        self.assertIsNone(truth)
        self.assertIsNone(renamed)
        self.assertTrue(self.draft().exists())

    def test_draft_store_archives_only_first_overwrite(self):
        first = make_truth()
        sa.save_atomic(first, self.draft())
        store = sa.DraftStore(self.draft(), archive_dir=self.archive)
        store.write(first)  # 内容相同：不归档
        self.assertIsNone(store.archived)
        second = self.labeled()
        store.write(second)  # 第一次内容不同：先归档旧文件
        self.assertIsNotNone(store.archived)
        self.assertEqual(sa.load(store.archived)['checkpoints'][0]['dancers'], {})
        self.assertEqual(second['provenance']['previous_draft_archived_to'], str(store.archived))
        third = self.labeled(dancer=2, point=(0.3, 0.3))
        store.write(third)  # 同一会话第二次写：不再归档
        self.assertEqual(len(list(self.archive.iterdir())), 1)
        self.assertEqual(sa.load(self.draft())['checkpoints'][0]['dancers']['2']['state'], 'visible')

    def test_archive_stays_under_repo_root_after_chdir(self):
        repo = self.root / 'repo'
        draft = sa.sparse_draft_path(repo, 'studio-XX')
        sa.save_atomic(make_truth(), draft)
        store = sa.DraftStore(draft, archive_dir=repo / sa.ARCHIVE_RELATIVE, repo_root=repo)
        scratch = self.root / 'elsewhere'
        scratch.mkdir()
        cwd = os.getcwd()
        try:
            os.chdir(scratch)  # 命令行从别处启动：归档目录不能跟着 cwd 走
            labeled = self.labeled()
            store.write(labeled)
        finally:
            os.chdir(cwd)
        archived = sorted((repo / sa.ARCHIVE_RELATIVE).glob('*.json'))
        self.assertEqual(len(archived), 1)
        self.assertEqual(Path(store.archived), archived[0])
        self.assertEqual(labeled['provenance']['previous_draft_archived_to'],
                         archived[0].relative_to(repo).as_posix())
        self.assertFalse((scratch / '.tmp-tests').exists())

    def test_atomic_write_failure_keeps_previous_draft(self):
        sa.save_atomic(self.labeled(), self.draft())
        before = self.draft().read_text(encoding='utf-8')
        blocker = self.root / 'blocker'
        blocker.write_text('x', encoding='utf-8')
        with self.assertRaises(OSError):
            sa.save_text_atomic('{}', blocker / 'draft.json')
        self.assertEqual(self.draft().read_text(encoding='utf-8'), before)


def dense_fixture():
    """两帧 10 Hz 逐帧真值：1 号人工确认可见、2 号代理复核可见、3 号遮挡，第二帧 3 号插值。"""
    def row(dancer, visibility, provenance, confirmed, bbox=None):
        return {'role': 'target', 'dancer_id': dancer, 'visibility': visibility, 'provenance': provenance,
                'user_confirmed': confirmed, 'bbox': bbox}
    return {
        'asset_id': 'studio-XX', 'source_sha256': 'a' * 64, 'expected_k': 3,
        'frames': [
            {'pts': 0.0, 'source_frame_index': 0, 'truth': [
                row(1, 'visible', 'tracklet_proposal', True, [100, 200, 300, 600]),
                row(2, 'visible', 'agent_reviewed', False, [500, 200, 700, 600]),
                row(3, 'occluded', 'occluded', True)]},
            {'pts': 5.0, 'source_frame_index': 50, 'truth': [
                row(1, 'visible', 'user_detection', True, [110, 200, 310, 600]),
                row(2, 'visible', 'tracklet_proposal', True, [510, 200, 710, 600]),
                row(3, 'interpolated', 'interpolated', False, [900, 200, 1000, 600])]},
        ]}


def bundle_fixture():
    return {'asset_id': 'studio-XX', 'source_sha256': 'a' * 64, 'width': 1920, 'height': 1080,
            'frames': [{'index': 0, 'pts': 0.0}, {'index': 300, 'pts': 5.0}]}


class DenseDerivationTests(unittest.TestCase):
    """由冻结逐帧真值转换稀疏草稿：人工确认的照搬，其余进待复核清单，复核完才能导出。"""

    def draft(self):
        return sa.draft_from_dense(dense_fixture(), bundle_fixture(), 3, dense_sha256='d' * 64,
                                   dense_path='studio-XX.truth.json')

    def test_grid_matches_annotation_tool(self):
        truth = self.draft()
        self.assertEqual([row['pts'] for row in truth['checkpoints']], [0.0, 5.0])
        self.assertEqual([row['source_frame_index'] for row in truth['checkpoints']], [0, 300])
        self.assertEqual(truth['review_status'], 'draft')

    def test_confirmed_states_are_copied_with_box_centre(self):
        dancers = self.draft()['checkpoints'][0]['dancers']
        self.assertEqual(dancers['1']['state'], 'visible')
        self.assertEqual(dancers['1']['point_xy_px'], [200.0, 400.0])
        self.assertEqual(dancers['1']['point_xy_norm'], [round(200 / 1920, 6), round(400 / 1080, 6)])
        self.assertEqual(dancers['3']['state'], 'occluded')

    def test_unconfirmed_and_interpolated_states_are_pending(self):
        truth = self.draft()
        pending = [(item['pts'], item['dancer'], item['reason']) for item in truth['provenance']['pending_review']]
        self.assertEqual(pending, [(0.0, '2', 'agent_reviewed'), (5.0, '3', 'interpolated')])
        self.assertEqual(truth['checkpoints'][0]['dancers']['2']['state'], 'visible')
        self.assertNotIn('3', truth['checkpoints'][1]['dancers'])
        derived = truth['provenance']['derived_from']
        self.assertEqual((derived['sha256'], derived['path']), ('d' * 64, 'studio-XX.truth.json'))

    def test_export_blocked_until_pending_resolved(self):
        truth = self.draft()
        problems = sa.export_gate(truth)
        self.assertTrue(any('待复核' in p for p in problems))
        sa.resolve_pending(truth, 0.0, '2')
        sa.set_dancer(truth, 5.0, 3, 'occluded')
        sa.resolve_pending(truth, 5.0, '3')
        self.assertEqual(sa.export_gate(truth), [])

    def test_source_mismatch_is_rejected(self):
        dense = dense_fixture()
        dense['source_sha256'] = 'b' * 64
        with self.assertRaisesRegex(ValueError, 'source_sha256'):
            sa.draft_from_dense(dense, bundle_fixture(), 3, dense_sha256='d' * 64, dense_path='x')

    def test_frame_outside_tolerance_leaves_checkpoint_pending(self):
        dense = dense_fixture()
        dense['frames'][1]['pts'] = 5.2
        truth = sa.draft_from_dense(dense, bundle_fixture(), 3, dense_sha256='d' * 64, dense_path='x')
        self.assertEqual(truth['checkpoints'][1]['dancers'], {})
        reasons = {item['reason'] for item in truth['provenance']['pending_review'] if item['pts'] == 5.0}
        self.assertEqual(reasons, {'no_dense_frame'})


class RegisteredDenseTests(unittest.TestCase):
    def test_hash_mismatch_refuses_to_convert(self):
        import derive_sparse_draft as dsd
        with tempfile.TemporaryDirectory() as tmp:
            dense = Path(tmp) / 'dense.json'
            dense.write_text(json.dumps(dense_fixture()), encoding='utf-8')
            registry = Path(tmp) / 'registry.json'
            registry.write_text(json.dumps({'formalTruth': {'studio-XX': {'path': str(dense), 'sha256': '0' * 64}}}),
                                encoding='utf-8')
            with self.assertRaisesRegex(ValueError, '哈希不符'):
                dsd.registered_dense('studio-XX', registry)
            good = hashlib.sha256(dense.read_bytes()).hexdigest()
            registry.write_text(json.dumps({'formalTruth': {'studio-XX': {'path': str(dense), 'sha256': good}}}),
                                encoding='utf-8')
            data, _path, digest = dsd.registered_dense('studio-XX', registry)
            self.assertEqual((data['asset_id'], digest), ('studio-XX', good))


class PendingReviewAppTests(unittest.TestCase):
    def stub_app(self, truth):
        app = sa.SparseAnnotationApp.__new__(sa.SparseAnnotationApp)
        app.truth, app.index, app.dancer, app.history = truth, 0, 2, []
        app.said, app.rendered, app.saved = [], 0, 0
        app.say = lambda text, colour='#166534': app.said.append(text)
        app.render = lambda: setattr(app, 'rendered', app.rendered + 1)
        app.autosave = lambda: setattr(app, 'saved', app.saved + 1)
        return app

    def draft(self):
        return sa.draft_from_dense(dense_fixture(), bundle_fixture(), 3, dense_sha256='d' * 64, dense_path='x')

    def test_confirm_keeps_value_and_undo_restores_pending(self):
        truth = self.draft()
        app = self.stub_app(truth)
        app.confirm_pending()
        self.assertEqual(len(truth['provenance']['pending_review']), 1)
        self.assertEqual(truth['checkpoints'][0]['dancers']['2']['state'], 'visible')
        self.assertEqual(app.saved, 1)
        app.undo()
        self.assertEqual(len(truth['provenance']['pending_review']), 2)
        self.assertEqual(truth['checkpoints'][0]['dancers']['2']['state'], 'visible')

    def test_remark_resolves_pending(self):
        truth = self.draft()
        app = self.stub_app(truth)
        app.mark('occluded')
        self.assertEqual([i['dancer'] for i in truth['provenance']['pending_review']], ['3'])
        app.undo()
        self.assertEqual(truth['checkpoints'][0]['dancers']['2']['state'], 'visible')
        self.assertEqual(len(truth['provenance']['pending_review']), 2)

    def test_confirm_on_non_pending_dancer_does_nothing(self):
        truth = self.draft()
        app = self.stub_app(truth)
        app.dancer = 1
        app.confirm_pending()
        self.assertEqual(len(truth['provenance']['pending_review']), 2)
        self.assertEqual(app.saved, 0)

    def test_next_pending_jumps_to_checkpoint_and_dancer(self):
        truth = self.draft()
        app = self.stub_app(truth)
        app.dancer = 1
        app.next_pending()
        self.assertEqual((app.index, app.dancer), (0, 2))
        app.confirm_pending()
        app.next_pending()
        self.assertEqual((app.index, app.dancer), (1, 3))


class LineEndingTests(unittest.TestCase):
    """Windows 上写盘必须是 LF：冻结件的 SHA-256 按库内 blob（LF 字节）登记。"""

    def test_save_writes_lf_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            saved = sa.save(make_truth(k=2, duration=5.0), Path(tmp) / 'a.json')
            self.assertNotIn(b'\r', saved.read_bytes())

    def test_atomic_save_writes_lf_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            saved = sa.save_atomic(make_truth(k=2, duration=5.0), Path(tmp) / 'b.json')
            self.assertNotIn(b'\r', saved.read_bytes())

    def test_archive_writes_lf_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = sa.archive_text('{\n  "a": 1\n}\n', Path(tmp) / 'c.json', archive_dir=Path(tmp) / 'archive')
            self.assertNotIn(b'\r', target.read_bytes())


class LauncherCloseTests(unittest.TestCase):
    """关视频库时，稀疏窗口的脏状态也参与检查（2026-10-26 00:35 决策）。"""

    class _Root:
        def __init__(self, alive=True):
            self.alive = alive

        def winfo_exists(self):
            return self.alive

    class _App:
        def __init__(self, alive=True, dirty=False):
            self.root = LauncherCloseTests._Root(alive)
            self.dirty = dirty

    def test_dirty_sparse_window_blocks_close(self):
        import launcher
        self.assertTrue(launcher.has_unsaved({}, {'studio-06': self._App(dirty=True)}))
        self.assertFalse(launcher.has_unsaved({}, {'studio-06': self._App(dirty=False)}))
        self.assertFalse(launcher.has_unsaved({}, {'studio-06': self._App(alive=False, dirty=True)}))
