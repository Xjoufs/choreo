"""t2_lock 的单元测试：代码闭包、核对能发现改动。

python -m unittest test_t2_lock -v
"""
import json
import tempfile
import unittest
from pathlib import Path

import t2_lock


class Closure(unittest.TestCase):
    def test_closure_covers_runner_and_its_dependencies(self):
        names = {p.name for p in t2_lock.closure()}
        for n in ('t1_sealed_runner.py', 't1_anchor_combo_r3s.py', 't1_anchor_combo_r3.py', 't1_anchor_combo.py', 't1_anchor_sim.py',
                  't1_identity.py', 'sparse_metrics_v2.py', 'sparse_annotate.py', 't2_lock.py'):
            self.assertIn(n, names)


class Verify(unittest.TestCase):
    def test_unchanged_file_has_no_problem_and_changed_file_is_reported(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / 'x.py'
            f.write_text('a = 1\n', encoding='utf-8')
            lock = {'files': {str(f): t2_lock.file_hashes(f)}}
            self.assertEqual(t2_lock.verify(lock), [])
            f.write_text('a = 2\n', encoding='utf-8')
            self.assertEqual([p['problem'] for p in t2_lock.verify(lock)], ['changed'])

    def test_missing_file_is_reported(self):
        lock = {'files': {str(Path(tempfile.gettempdir()) / 'no-such-file-t2.py'): {'sha256_lf': 'x'}}}
        self.assertEqual([p['problem'] for p in t2_lock.verify(lock)], ['missing'])

    def test_crlf_checkout_still_matches(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / 'x.py'
            f.write_bytes(b'a = 1\n')
            lock = {'files': {str(f): t2_lock.file_hashes(f)}}
            f.write_bytes(b'a = 1\r\n')
            self.assertEqual(t2_lock.verify(lock), [])


if __name__ == '__main__':
    unittest.main()
