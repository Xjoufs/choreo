"""A frozen bundle may retain the exact previous path; no guessed aliases."""
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import policy as module


class SourceRenameTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.source, self.old = root/'studio-05.mp4', root/'old-name.mp4'
        self.source.write_bytes(b'SYNTHETIC_NOT_VIDEO')
        sha = module.digest(self.source)
        self.entry = dict(id='studio-05', sourcePath=str(self.source), renamedFromPath=str(self.old), sha256=sha)
        self.inventory = root/'STUDIO_INVENTORY.json'
        self.inventory.write_text(json.dumps({'files':[self.entry]}))
        self.policy = dict(schema='choreostage-fixed-camera-suite-policy-v4',version=5,
            fixedCameraScope=dict(developmentIds=['studio-05'],sealedIds=['studio-02'],excludedRecordingIds=[]),
            studioCases=[dict(id='studio-05',partition='development',sourcePath=str(self.source),sourceSHA256=sha,
                              byteSize=self.source.stat().st_size)],legacyPolicy={'cases':[]},
            annotation=dict(allowedIds=['studio-05'],currentStudioId='studio-05'),
            studioInventoryPath=str(self.inventory),studioInventorySHA256=module.digest(self.inventory))

    def verify(self, old=None):
        return module.verify_asset(self.policy,'studio-05','annotation',source_override=self.old if old is None else old)

    def replace_inventory(self, **updates):
        self.entry.update(updates)
        self.inventory.write_text(json.dumps({'files':[self.entry]}))
        self.policy['studioInventorySHA256']=module.digest(self.inventory)

    def test_exact_registered_previous_path_resolves_current_source(self):
        self.assertFalse(self.old.exists())
        self.assertEqual(self.verify()['sourcePath'],str(self.source))

    def test_current_path_still_resolves_without_history(self):
        self.assertEqual(self.verify(self.source)['sourcePath'],str(self.source))

    def test_unregistered_old_name_is_rejected(self):
        with self.assertRaisesRegex(ValueError,'Source path differs'):
            self.verify(self.old.with_name('another-name.mp4'))

    def test_alias_requires_pinned_inventory_bytes(self):
        self.inventory.write_text('{}')
        with self.assertRaisesRegex(ValueError,'Inventory hash mismatch'):
            self.verify()

    def test_alias_must_match_asset_hash_and_current_path(self):
        for updates in [dict(id='studio-03'),dict(sha256='0'*64),dict(sourcePath=str(self.old))]:
            with self.subTest(updates=updates):
                saved=copy.deepcopy(self.entry)
                self.replace_inventory(**updates)
                with self.assertRaisesRegex(ValueError,'Source path differs'):
                    self.verify()
                self.entry=saved
                self.replace_inventory()

    def test_duplicate_alias_is_rejected(self):
        self.inventory.write_text(json.dumps({'files':[self.entry,self.entry]}))
        self.policy['studioInventorySHA256']=module.digest(self.inventory)
        with self.assertRaisesRegex(ValueError,'Source path differs'):
            self.verify()

    def test_current_source_still_needs_exact_original_bytes(self):
        self.source.write_bytes(b'CHANGED_NOT_VIDEO')
        with self.assertRaisesRegex(ValueError,'Source hash/size differs'):
            self.verify()

    def test_sealed_rejected_before_inventory_or_source_open(self):
        with patch('pathlib.Path.open',side_effect=AssertionError('no media or inventory open')):
            with self.assertRaisesRegex(ValueError,'DENY_SEALED'):
                module.verify_asset(self.policy,'studio-02','annotation',source_override=self.old)

    def test_pre_rename_policy_rejects_override_before_any_hash_read(self):
        self.policy['version']=3
        with patch.object(module,'digest',side_effect=AssertionError('must reject before hashing')):
            with self.assertRaisesRegex(ValueError,'Source path differs'):
                self.verify()

    def test_alias_cannot_cross_directory_before_any_hash_read(self):
        with patch.object(module,'digest',side_effect=AssertionError('must reject outside directory')):
            with self.assertRaisesRegex(ValueError,'Source path differs'):
                self.verify(self.old.parent.parent/'sealed.mp4')


if __name__ == '__main__':
    unittest.main()
