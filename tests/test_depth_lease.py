"""Offline Linux camera-lease tests with an idle synthetic worker (no camera/ROS)."""
import base64
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest


@unittest.skipUnless(hasattr(os, 'fork'), 'supervisor runs on Linux PC2')
class LeaseTests(unittest.TestCase):
    def exercise(self, disconnect, stubborn=False):
        source = Path(__file__).parents[1] / 'scripts/pc2/depth_lease.py'
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            handler = 'signal.SIG_IGN' if stubborn else 'lambda *_:sys.exit(0)'
            code = ('import os,signal,sys,time\nfrom pathlib import Path\n' +
                    f'signal.signal(signal.SIGTERM,{handler})\n' +
                    f'Path({str(path/"started")!r}).write_text(str(os.getpid()))\n' +
                    'try:\n while True: time.sleep(.1)\n' +
                    f'finally: Path({str(path/"released")!r}).touch()\n')
            with subprocess.Popen([sys.executable, str(source)], stdin=subprocess.PIPE) as controller:
                controller.stdin.write(base64.b64encode(code.encode())+b'\n');controller.stdin.flush()
                started = time.monotonic()
                while not (path/'started').is_file() and time.monotonic()-started<2:
                    time.sleep(.02)
                self.assertTrue((path/'started').is_file())
                pid = int((path/'started').read_text())
                for _ in range(7):
                    controller.stdin.write(b'.');controller.stdin.flush();time.sleep(.25)
                self.assertIsNone(controller.poll())
                if disconnect:
                    controller.stdin.close()
                self.assertEqual(controller.wait(timeout=3),0)
                self.assertFalse(Path('/proc',str(pid)).exists())
                self.assertEqual((path/'released').is_file(),not stubborn)

    def test_clean_disconnect_releases(self):
        self.exercise(disconnect=True)

    def test_missing_heartbeat_releases_with_open_stdin(self):
        self.exercise(disconnect=False)

    def test_hung_sdk_process_terminated_when_heartbeat_lost(self):
        self.exercise(disconnect=False,stubborn=True)


if __name__=='__main__':
    unittest.main()
