import copy
import json
import math
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import ground_truth as gt
from policy import digest

try:
    import continuation
except ModuleNotFoundError:
    continuation = None


def fixture():
    frames = [dict(index=i, pts=i/10, detector_ran=True, detections=[dict(id=f'd{i}', bbox=[10+i, 10, 30+i, 80], score=.9)])
              for i in range(9)]
    return dict(asset_id='synthetic', source_sha256='synthetic-source', width=200, height=120,
                frames=frames, tracklets=[dict(id=f't{j+1}', points=[
                    dict(frame_index=i, detection_id=f'd{i}') for i in (j*3, j*3+2)]) for j in range(3)])


def appearance_for(bundle, bundle_hash='bundle-hash'):
    return dict(schema='fixed-camera-continuation-appearance-v1', bundle_sha256=bundle_hash,
                asset_id=bundle['asset_id'], source_sha256=bundle['source_sha256'],
                purpose='ANNOTATION_ASSISTANCE_NOT_FORMAL_TRACKER',
                model=dict(name='osnet_x0_25_msmt17', dimension=512, normalization='L2',
                           weights_sha256='cf55163d78fc44c62c82f85ab62d39f10438679b5abe8c698ae08cfa84aa6e18',
                           loader_sha256='32b6bdf036abb39280a508cbb204af404ef6f2be28440c5e4d59816d8063d4e9',
                           source_sha256='c7c1c29187d6330f859c91da229271531920464c7011aec13842a086b2263cae'),
                preprocessing=dict(shape=[3, 256, 128], order='RGB', resize='Pillow BILINEAR',
                                   scale='1/255', mean=[.485, .456, .406], std=[.229, .224, .225],
                                   crop='DETECTION_BBOX_FLOOR_CEIL_FROM_AUTHORIZED_PREVIEW'),
                embeddings={f'{f["index"]}:{d["id"]}': [1.0]+[0.0]*511
                            for f in bundle['frames'] for d in f['detections']})


def assign(session, tracklet_id, role, dancer_id, appearance, enabled=True):
    if continuation is not None:
        return continuation.assign_with_continuation(session, tracklet_id, role, dancer_id, appearance, enabled)
    gt.assign_tracklet(session, tracklet_id, role, dancer_id)
    return dict(assigned=[tracklet_id], reason='Existing single-tracklet assignment', links=[])


class ContinuationTests(unittest.TestCase):
    def setUp(self):
        self.bundle = fixture()
        self.session = gt.new_session(self.bundle, 'bundle-hash')
        gt.set_setup_selection(self.session, 1, [10, 10, 30, 80], 0)
        gt.set_setup_selection(self.session, 2, [60, 10, 80, 80], 0)
        self.appearance = appearance_for(self.bundle)

    def run_chain(self, **kwargs):
        return assign(self.session, 't1', 'target', 1, self.appearance, **kwargs)

    def test_forward_chain_reduces_clicks_but_never_confirms_truth(self):
        result = self.run_chain()
        self.assertEqual(result['assigned'], ['t1', 't2', 't3'])
        self.assertEqual(self.session['reviewed_frames'], [])
        self.assertEqual(len(self.session['truth']), 9)
        self.assertEqual(self.bundle, fixture())
        self.assertEqual(len([link for link in result['links'] if link['accepted']]), 2)
        self.assertTrue(all(r['provenance'] in ('auto_continuation_proposal','interpolated_proposal') for r in self.session['truth']
                            if r['source_tracklet'] in ('t2', 't3')))
        with self.assertRaises(ValueError):
            gt.export_truth(self.session)

    def test_disabled_and_missing_appearance_only_assign_current(self):
        for appearance, enabled in [(None, True), (self.appearance, False)]:
            session = copy.deepcopy(self.session)
            result = assign(session, 't1', 'target', 1, appearance, enabled)
            self.assertEqual(result['assigned'], ['t1'])
            self.assertEqual(len(session['truth']), 3)
            self.assertNotIn('role', gt.tracklet(session, 't2'))

    def test_non_target_does_not_propagate(self):
        result = assign(self.session, 't1', 'mirror', None, self.appearance)
        self.assertEqual(result['assigned'], ['t1'])
        self.assertEqual(self.session['truth'][0]['role'], 'mirror')

    def test_time_limit_stops_instead_of_skipping_a_gap(self):
        for frame in self.session['frames'][3:]:
            frame['pts'] += .401
        self.assertEqual(self.run_chain()['assigned'], ['t1'])

    def test_gap_boundary_is_inclusive(self):
        for frame in self.session['frames'][3:]:
            frame['pts'] += .4
        self.assertEqual(self.run_chain()['assigned'], ['t1', 't2', 't3'])

    def test_no_backward_or_overlapping_continuation(self):
        result = assign(self.session, 't2', 'target', 1, self.appearance)
        self.assertEqual(result['assigned'], ['t2', 't3'])
        self.assertNotIn('role', gt.tracklet(self.session, 't1'))

    def test_far_space_or_scale_stops_even_when_appearance_matches(self):
        for box in ([140, 10, 160, 80], [0, 0, 60, 110]):
            session = copy.deepcopy(self.session)
            for frame in session['frames'][3:]:
                frame['detections'][0]['bbox'] = box
            self.assertEqual(assign(session, 't1', 'target', 1, self.appearance)['assigned'], ['t1'])

    def test_low_appearance_stops_even_when_space_matches(self):
        for index in (3, 5):
            self.appearance['embeddings'][f'{index}:d{index}'] = [.89, math.sqrt(1-.89**2)]+[0.0]*510
        self.assertEqual(self.run_chain()['assigned'], ['t1'])

    def test_missing_detection_key_never_falls_back_to_space(self):
        del self.appearance['embeddings']['3:d3']
        self.assertEqual(self.run_chain()['assigned'], ['t1'])

    def test_split_tracklet_uses_detection_keys_not_stale_start_end(self):
        gt.tracklet(self.session, 't2').update(start_pts=999, end_pts=999)
        new_id = gt.split_tracklet(self.session, 't2', 5)
        self.assertEqual(self.run_chain()['assigned'], ['t1', 't2', new_id, 't3'])

    def add_competitor(self, cosine):
        points = []
        for i in (3, 5):
            self.session['frames'][i]['detections'].append(dict(id=f'alt{i}', bbox=[13, 10, 33, 80]))
            points.append(dict(frame_index=i, detection_id=f'alt{i}'))
            self.appearance['embeddings'][f'{i}:alt{i}'] = [cosine, math.sqrt(1-cosine**2)]+[0.0]*510
        self.session['tracklets'].append(dict(id='competitor', points=points))

    def test_appearance_margin_rejects_ambiguous_nearby_tracks(self):
        self.add_competitor(.93)
        self.assertEqual(self.run_chain()['assigned'], ['t1'])

    def test_distinct_appearance_competitor_does_not_block_clear_link(self):
        self.add_competitor(.8)
        result = self.run_chain()
        self.assertEqual(result['assigned'], ['t1', 't2', 't3'])
        accepted = next(link for link in result['links'] if link['accepted'])
        self.assertAlmostEqual(accepted['margin'], .2)

    def test_missing_competitor_appearance_stops_not_ignores_competitor(self):
        self.add_competitor(.8)
        del self.appearance['embeddings']['3:alt3']
        self.assertEqual(self.run_chain()['assigned'], ['t1'])

    def test_existing_assigned_roles_are_never_replaced_or_skipped(self):
        for role, dancer in [('target', 2), ('target', 1), ('mirror', None), ('non_target', None), ('bystander', None)]:
            session = copy.deepcopy(self.session)
            gt.assign_tracklet(session, 't2', role, dancer)
            preserved = copy.deepcopy([r for r in session['truth'] if r['source_tracklet'] == 't2'])
            self.assertEqual(assign(session, 't1', 'target', 1, self.appearance)['assigned'], ['t1'])
            self.assertEqual([r for r in session['truth'] if r['source_tracklet'] == 't2'], preserved)
            self.assertNotIn('role', gt.tracklet(session, 't3'))

    def test_manual_detection_box_visibility_and_review_boundaries_stop(self):
        for kind in ('detection', 'box', 'visibility', 'reviewed'):
            session = copy.deepcopy(self.session)
            if kind == 'detection':
                gt.label_detection(session, 3, 'd3', 'mirror', None)
            elif kind == 'box':
                gt.add_manual_box(session, 4, [90, 10, 110, 80], 1)
            elif kind == 'visibility':
                gt.mark_visibility(session, 4, 1, 'occluded')
            else:
                session['reviewed_frames'] = [4]
            manual = copy.deepcopy(session['truth'])
            self.assertEqual(assign(session, 't1', 'target', 1, self.appearance)['assigned'], ['t1'])
            self.assertTrue(all(row in session['truth'] for row in manual))
            self.assertEqual(session['reviewed_frames'], [4] if kind == 'reviewed' else [])

    def test_current_explicit_assignment_still_preserves_manual_truth(self):
        gt.add_manual_box(self.session, 1, [90, 10, 110, 80], 1)
        manual = copy.deepcopy(self.session['truth'][0])
        self.run_chain()
        self.assertIn(manual, self.session['truth'])

    def test_current_setup_detection_anchor_allows_chain_without_overwriting_human_box(self):
        gt.label_detection(self.session, 0, 'd0', 'target', 1)
        anchor = copy.deepcopy(self.session['truth'][0])
        self.assertEqual(self.run_chain()['assigned'], ['t1', 't2', 't3'])
        self.assertIn(anchor, self.session['truth'])
        self.assertEqual(self.session['reviewed_frames'], [])

    def test_future_same_person_human_anchor_is_still_a_stop_boundary(self):
        gt.label_detection(self.session, 3, 'd3', 'target', 1)
        anchor = copy.deepcopy(self.session['truth'][0])
        self.assertEqual(self.run_chain()['assigned'], ['t1'])
        self.assertIn(anchor, self.session['truth'])

    def test_manually_deleted_future_detection_stops_chain(self):
        self.session['ignored_detections'] = [dict(frame_index=3, detection_id='d3')]
        self.assertEqual(self.run_chain()['assigned'], ['t1'])
        self.assertNotIn('role', gt.tracklet(self.session, 't3'))

    def test_other_dancer_manual_box_on_future_detection_or_interpolation_stops(self):
        for index in (3, 4):
            session = copy.deepcopy(self.session)
            gt.add_manual_box(session, index, [10+index, 10, 30+index, 80], 2)
            manual = copy.deepcopy(session['truth'][0])
            self.assertEqual(assign(session, 't1', 'target', 1, self.appearance)['assigned'], ['t1'])
            self.assertIn(manual, session['truth'])
            self.assertFalse(any(row['dancer_id'] == 1 and row['frame_index'] == index for row in session['truth']))

    def test_inter_track_gap_cannot_skip_manual_visibility_or_reviewed_frame(self):
        for kind in ('visibility', 'reviewed'):
            session = copy.deepcopy(self.session)
            gt.tracklet(session, 't2')['points'][0] = dict(frame_index=4, detection_id='d4')
            if kind == 'visibility':
                gt.mark_visibility(session, 3, 1, 'out_of_view')
            else:
                session['reviewed_frames'] = [3]
            self.assertEqual(assign(session, 't1', 'target', 1, self.appearance)['assigned'], ['t1'])

    def test_wrong_bundle_appearance_raises_before_session_mutation(self):
        self.appearance['bundle_sha256'] = 'different'
        before = copy.deepcopy(self.session)
        with self.assertRaises(ValueError):
            self.run_chain()
        self.assertEqual(self.session, before)


class AppearanceLoadingTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(continuation, 'Appearance validation is not implemented')
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.bundle_path = Path(self.directory.name)/'BUNDLE.json'
        self.bundle = fixture()
        self.bundle_path.write_text(json.dumps(self.bundle), encoding='utf-8')
        self.bundle_hash = digest(self.bundle_path)
        self.path = self.bundle_path.with_name('CONTINUATION_APPEARANCE.json')
        self.data = appearance_for(self.bundle, self.bundle_hash)

    def save(self):
        self.path.write_text(json.dumps(self.data), encoding='utf-8')

    def test_missing_sidecar_is_explicit_none(self):
        self.assertIsNone(continuation.load_appearance(self.bundle_path, self.bundle_hash))

    def test_valid_sidecar_roundtrip_keeps_all_detection_keys(self):
        self.save()
        result = continuation.load_appearance(self.bundle_path, self.bundle_hash)
        self.assertEqual(result['embeddings'], self.data['embeddings'])
        self.assertIn('1:d1', result['embeddings'])

    def test_wrong_bundle_source_model_or_preprocessing_is_rejected(self):
        for field, value in [('bundle_sha256', 'different'), ('source_sha256', 'different'),
                             ('model', {}), ('preprocessing', {}), ('purpose', 'FORMAL_TRACKER')]:
            data = copy.deepcopy(self.data)
            self.data[field] = value
            self.save()
            with self.assertRaises(ValueError):
                continuation.load_appearance(self.bundle_path, self.bundle_hash)
            self.data = data

    def test_missing_extra_nonfinite_wrong_dimension_or_nonunit_vectors_are_rejected(self):
        invalid = [[], [0.0]*512, [float('nan')]+[0.0]*511, [float('inf')]+[0.0]*511, [2.0]+[0.0]*511]
        for vector in invalid:
            self.data['embeddings']['0:d0'] = vector
            self.save()
            with self.assertRaises(ValueError):
                continuation.load_appearance(self.bundle_path, self.bundle_hash)
        self.data = appearance_for(self.bundle, self.bundle_hash)
        del self.data['embeddings']['1:d1']
        self.save()
        with self.assertRaises(ValueError):
            continuation.load_appearance(self.bundle_path, self.bundle_hash)
        self.data = appearance_for(self.bundle, self.bundle_hash)
        self.data['embeddings']['1:foreign'] = [1.0]+[0.0]*511
        self.save()
        with self.assertRaises(ValueError):
            continuation.load_appearance(self.bundle_path, self.bundle_hash)

    def test_changed_bundle_bytes_are_rejected(self):
        self.save()
        self.bundle_path.write_text(json.dumps(self.bundle)+' ', encoding='utf-8')
        with self.assertRaises(ValueError):
            continuation.load_appearance(self.bundle_path, self.bundle_hash)


if __name__ == '__main__':
    unittest.main()
