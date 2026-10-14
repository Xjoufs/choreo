import importlib.util
from pathlib import Path
import json
import tempfile
import unittest


MODULE = Path(__file__).with_name('funnel-extract.py')
spec = importlib.util.spec_from_file_location('funnel_extract', MODULE)
extract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extract)


class PolicyTests(unittest.TestCase):
    def setUp(self):
        self.policy = {
            'developmentCases': ['case1', 'case3', 'case6'],
            'sealedCases': ['case2'],
            'authorizedCaseDirectory': 'C:/fixtures',
            'cases': [
                {'id': 'case1', 'file': 'case1.mp4', 'partition': 'development'},
                {'id': 'case2', 'file': 'case2.mp4', 'partition': 'sealed'},
                {'id': 'case3', 'file': '../case3.mp4', 'partition': 'development'},
            ],
        }

    def test_authorized_development_case(self):
        self.assertEqual(extract.authorize_case(self.policy, 'case1')['file'], 'case1.mp4')

    def test_sealed_and_unknown_rejected_before_media_access(self):
        for case_id in ['case2', 'case8', 'original', '../case1']:
            with self.subTest(case_id=case_id), self.assertRaises(ValueError):
                extract.authorize_case(self.policy, case_id)

    def test_path_traversal_rejected(self):
        with self.assertRaises(ValueError):
            extract.authorize_case(self.policy, 'case3')

    def test_showinfo_preserves_actual_pts(self):
        text = 'config in time_base: 1/60000, frame_rate: 60000/1001\n'
        text += 'n: 0 pts: 0 pts_time:0 s:1920x1080\n'
        text += 'n: 1 pts: 6006 pts_time:0.1001 s:1920x1080\n'
        rows = extract.parse_showinfo(text)
        self.assertEqual(rows[1]['sourcePTS'], 6006)
        self.assertEqual(rows[1]['sourceTimeScale'], 60000)
        self.assertEqual(rows[1]['timestamp'], 0.1001)

    def test_nonzero_first_pts_is_not_silently_reset(self):
        rows = extract.parse_showinfo('config in time_base: 1/90000\nn: 0 pts: 3003 pts_time:0.0333667 s:640x480')
        self.assertEqual(rows[0]['sourcePTS'], 3003)
        self.assertEqual(rows[0]['timestamp'], 3003 / 90000)

    def test_wsl_warning_does_not_corrupt_ffmpeg_showinfo(self):
        warning = 'wsl: host warning\r\n'.encode('utf-16-le')
        showinfo = b'config in time_base: 1/60000\nn: 0 pts: 0 pts_time:0 s:640x480\n'
        rows = extract.parse_showinfo(extract.decode_text(warning + showinfo))
        self.assertEqual(rows[0]['imageSize'], {'width': 640, 'height': 480})

    def test_spawn_error_is_recorded_before_raising(self):
        base = MODULE.parents[2] / '.tmp-tests/research/2026-10-09-funnel/test-events'
        base.mkdir(parents=True, exist_ok=True)
        directory = Path(tempfile.mkdtemp(prefix='spawn-', dir=base))
        with self.assertRaises(RuntimeError):
            extract.command_event(directory, 'missing', [str(directory / 'does-not-exist.exe')])
        event = json.loads((directory / 'missing.command.json').read_text())
        self.assertIsNone(event['exitCode'])
        self.assertEqual(event['error']['type'], 'FileNotFoundError')


if __name__ == '__main__':
    unittest.main()
