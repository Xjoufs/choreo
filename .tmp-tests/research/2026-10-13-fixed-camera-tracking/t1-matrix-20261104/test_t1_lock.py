"""锁定记录（t1_lock）的测试：文件哈希按 LF 归一，核对能发现改动。先写测试再写实现。

python -m unittest test_t1_lock -v
"""
import hashlib
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import t1_lock as tl  # noqa: E402


class HashTests(unittest.TestCase):
    def test_lf_normalised_hash_ignores_crlf_checkout(self):
        with tempfile.TemporaryDirectory() as d:
            a, b = Path(d) / 'a.py', Path(d) / 'b.py'
            a.write_bytes(b'x = 1\ny = 2\n')
            b.write_bytes(b'x = 1\r\ny = 2\r\n')
            self.assertEqual(tl.file_hashes(a)['sha256_lf'], tl.file_hashes(b)['sha256_lf'])
            self.assertEqual(tl.file_hashes(a)['sha256'], hashlib.sha256(b'x = 1\ny = 2\n').hexdigest())
            self.assertNotEqual(tl.file_hashes(a)['sha256'], tl.file_hashes(b)['sha256'])

    def test_verify_reports_changed_and_missing_files(self):
        with tempfile.TemporaryDirectory() as d:
            a, b = Path(d) / 'a.py', Path(d) / 'b.py'
            a.write_bytes(b'x = 1\n')
            b.write_bytes(b'y = 1\n')
            lock = {'code': {str(a): tl.file_hashes(a), str(b): tl.file_hashes(b)}}
            self.assertEqual(tl.verify(lock), [])
            a.write_bytes(b'x = 2\n')
            b.unlink()
            self.assertEqual(sorted(p['problem'] for p in tl.verify(lock)), ['changed', 'missing'])

    def test_function_hash_is_stable_and_specific(self):
        import t1_v6
        h1 = tl.function_hash(t1_v6, 'confidences')
        self.assertEqual(h1, tl.function_hash(t1_v6, 'confidences'))
        self.assertNotEqual(h1, tl.function_hash(t1_v6, 'rule2_raw'))


if __name__ == '__main__':
    unittest.main()
