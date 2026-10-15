import copy
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import bundle_io
import prepare_pilot
from policy import authorize_asset, digest, verify_asset
from test_core import fixture


class PolicyV3Tests(unittest.TestCase):
    def setUp(self):
        self.policy = json.loads(Path(__file__).with_name('SUITE_POLICY.json').read_text('utf-8'))
        # Retain the historical v3 pilot gate as a regression fixture.
        self.policy.update(schema='choreostage-fixed-camera-suite-policy-v3', version=3)
        self.policy['annotation'].update(currentStudioId='studio-05', userPilotConfirmed=False,
                                         allowedIds=['case1', 'case3', 'studio-05'])
        self.policy['annotation'].pop('accessMode', None)

    def unlocked(self):
        result = copy.deepcopy(self.policy)
        result['annotation'].update(userPilotConfirmed=True, currentStudioId='studio-10')
        result['annotation']['allowedIds'].append('studio-10')
        return result

    def test_declared_partitions_and_unknown_intros(self):
        self.assertEqual(self.policy['version'], 3)
        expected = {
            'studio-06': (12, 'development'), 'studio-07': (4, 'sealed'),
            'studio-08': (4, 'development'), 'studio-09': (5, 'sealed'),
            'studio-10': (5, 'development'), 'studio-11': (6, 'development'),
            'studio-12': (6, 'camera-check'), 'studio-13': (9, 'sealed'),
            'studio-14': (None, 'excluded'),
        }
        actual = {row['id']: row for row in self.policy['studioCases']}
        for asset, (count, group) in expected.items():
            self.assertIn(asset, actual)
            row = actual[asset]
            self.assertEqual((row['declaredK'], row['partition']), (count, group))
            self.assertIsNone(row['hasIntro'])
            self.assertFalse(row['metadataVerified'])
            self.assertEqual(row['rawIntro'], '—' if asset == 'studio-14' else '<有/无>')
            self.assertNotIn('sourcePath', row)
            self.assertNotIn('fileName', row)
            self.assertEqual(len(row['sourceSHA256']), 64)

    def test_camera_check_cannot_enter_tracking_annotation_or_scoring(self):
        row = authorize_asset(self.policy, 'studio-12', 'camera-check')
        self.assertEqual(row['partition'], 'camera-check')
        for purpose in ['tracking', 'annotation', 'scoring']:
            with self.assertRaisesRegex(ValueError, 'DENY_CAMERA_CHECK_ONLY'):
                authorize_asset(self.policy, 'studio-12', purpose)

    def test_sealed_and_excluded_rejected_before_media_read(self):
        with patch('pathlib.Path.open', side_effect=AssertionError('media read')):
            for asset in ['studio-07', 'studio-09', 'studio-13', 'studio-14']:
                for purpose in ['annotation', 'tracking', 'scoring', 'camera-check']:
                    with self.assertRaisesRegex(ValueError, 'DENY_SEALED|DENY_EXCLUDED'):
                        verify_asset(self.policy, asset, purpose)

    def test_annotation_order_and_current_pilot_are_explicit(self):
        order = ['studio-05', 'studio-10', 'studio-06', 'studio-11', 'studio-08', 'studio-01', 'studio-03']
        self.assertEqual(self.policy['annotation'].get('studioOrder'), order)
        self.assertEqual(self.policy['annotation']['currentStudioId'], 'studio-05')
        self.assertFalse(self.policy['annotation']['userPilotConfirmed'])
        for asset in order[1:]:
            authorize_asset(self.policy, asset, 'tracking')
            with self.assertRaises(ValueError):
                authorize_asset(self.policy, asset, 'annotation')
        future = self.unlocked()
        self.assertEqual(authorize_asset(future, 'studio-10', 'annotation')['id'], 'studio-10')
        with self.assertRaisesRegex(ValueError, 'HOLD_ANNOTATION_ORDER'):
            authorize_asset(future, 'studio-05', 'annotation')

    def test_content_copy_is_rejected_before_hashing_or_decoding(self):
        policy = self.unlocked()
        with patch('pathlib.Path.open', side_effect=AssertionError('media read')):
            with self.assertRaisesRegex(ValueError, 'DENY_MEDIA_CONTENT_COPY'):
                verify_asset(policy, 'studio-10', 'annotation', persist_frames=True)
            for operation in [prepare_pilot.detect, prepare_pilot.track]:
                args = SimpleNamespace(policy='fixture-policy', asset='studio-10', output='unused', weights='unused')
                with patch('prepare_pilot.read_json', return_value=policy):
                    with self.assertRaisesRegex(ValueError, 'DENY_MEDIA_CONTENT_COPY'):
                        operation(args)

    def test_hash_only_reference_resolves_pinned_local_inventory(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / 'synthetic.bin'
            source.write_bytes(b'synthetic, not video')
            policy = copy.deepcopy(self.policy)
            row = next((r for r in policy['studioCases'] if r['id'] == 'studio-10'), None)
            self.assertIsNotNone(row)
            row.update(sourceSHA256=digest(source), byteSize=source.stat().st_size)
            inventory = root / 'inventory.json'
            inventory.write_text(json.dumps({'files': [dict(id='studio-10', sha256=digest(source), sourcePath=str(source))]}))
            policy.update(studioInventoryPath=str(inventory), studioInventorySHA256=digest(inventory))
            self.assertEqual(verify_asset(policy, 'studio-10', 'tracking')['sourcePath'], str(source))
            with patch('policy.digest', side_effect=AssertionError('hash read')):
                with self.assertRaisesRegex(ValueError, 'Source path differs'):
                    # Cached inventory verification still needs its hash, so check authorization separately.
                    direct = copy.deepcopy(policy)
                    next(r for r in direct['studioCases'] if r['id'] == 'studio-10')['sourcePath'] = str(source)
                    verify_asset(direct, 'studio-10', 'tracking', source_override=root/'other.bin')

    def test_low_resolution_separate_and_coverage_not_accepted(self):
        reporting = self.policy['metrics'].get('resolutionReporting', {})
        self.assertEqual(reporting.get('separateVideoIds'), ['studio-08'])
        self.assertIs(reporting.get('crossResolutionAggregation'), False)
        self.assertEqual(self.policy['evidenceScope'].get('maximumDeclaredStudioDancers'), 12)
        self.assertAlmostEqual(self.policy['evidenceScope']['maximumStudioDurationSeconds'], 217.733)
        self.assertFalse(self.policy['evidenceScope']['proves15People5Minutes'])

    def test_original_pilot_bundle_requires_exact_frozen_identity(self):
        validator = getattr(bundle_io, 'validate_bundle_policy', None)
        self.assertTrue(callable(validator), 'explicit frozen-bundle compatibility check required')
        bundle = fixture()
        bundle['policy_sha256'] = 'old-policy'
        policy = copy.deepcopy(self.policy)
        policy['annotation']['acceptedExistingBundles'] = [dict(
            assetId='studio-05', bundleSHA256='original-bundle', sourceSHA256='fixture', policySHA256='old-policy')]
        validator(bundle, 'original-bundle', policy, 'new-policy')
        with self.assertRaises(ValueError):
            validator(bundle, 'tampered-bundle', policy, 'new-policy')
        bundle['asset_id'] = 'studio-07'
        with self.assertRaises(ValueError):
            validator(bundle, 'original-bundle', policy, 'new-policy')

    def test_expected_k_draft_roundtrip_without_changing_bundle(self):
        from ground_truth import new_session
        with tempfile.TemporaryDirectory() as temp:
            bundle = fixture()
            session = new_session(bundle, 'fixture-bundle')
            session['expected_k'] = 4
            destination = Path(temp) / 'draft.json'
            bundle_io.save_draft(session, destination)
            self.assertEqual(bundle_io.open_draft(bundle, 'fixture-bundle', destination).get('expected_k'), 4)


if __name__ == '__main__':
    unittest.main()
