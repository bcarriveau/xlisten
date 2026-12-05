import importlib.util
import io
import tempfile
import unittest
from pathlib import Path
from email.message import Message

spec = importlib.util.spec_from_file_location("importer", Path(__file__).resolve().parents[1] / "phonesync/rootfs/usr/local/bin/playlist-import.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Reply(io.BytesIO):
    status = 200
    def __init__(self, b, size=None):
        super().__init__(b)
        self.headers = Message()
        self.headers["Content-Type"] = "audio/mpeg"
        if size is not None:
            self.headers["Content-Length"] = str(size)

class Fake(m.FPP):
    def __init__(self):
        self.host = "192.168.1.10"
        self.data = b"audio test"
        self.active = False
        self.size = None
        self.file_sizes = {"a.mp3": len(self.data), "b.mp3": len(self.data)}
    def json(self, path):
        return {
            "/api/plugin/xlisten": {"repoName": "xlisten"},
            "/api/playlists": ["Show"],
            "/api/files/Music": {"files": [{"name":n,"sizeBytes":len(self.data)} for n in ("a.mp3","b.mp3","c.mp3")]},
            "/api/playlist/Show?mergeSubs=1": {"leadIn": [{"mediaName":"a.mp3"}],
                "mainPlaylist": [{"mediaName":"a.mp3"}, {"type":"sequence","sequenceName":"b.fseq"},
                    {"mediaName":"c.mp3","enabled":0}], "leadOut":[]},
        }[path]
    def idle(self):
        return not self.active
    def get(self, path, headers=None):
        return Reply(self.data, self.size)

class Tests(unittest.TestCase):
    def test_status(self):
        with tempfile.TemporaryDirectory() as d:
            app = m.App(d, Path(d)/"state.json")
            self.assertEqual(app.status()["completed"], 0)
            app.busy, app.completed, app.total = True, 1, 3
            self.assertEqual(app.status()["total"], 3)
            self.assertTrue(app.status()["busy"])
            app.counts["Imported"] = 1
            self.assertEqual(app.status()["counts"]["Imported"], 1)
            # Loading the handler also checks the bundled template exists.
            self.assertTrue(callable(m.handler(app)))
    def test_plan(self):
        self.assertEqual(Fake().plan(["Show"]), (["a.mp3","b.mp3"], []))
        for n in ("../bad.mp3", "/bad.mp3", "bad\\name"):
            with self.assertRaises(ValueError):
                m.filename(n)
    def test_copy(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            f = Fake()
            result, record = m.copy_one(f,p,"a.mp3",None)
            self.assertEqual(result,"Imported")
            self.assertEqual((p/"a.mp3").read_bytes(),f.data)
            self.assertEqual(m.copy_one(f,p,"a.mp3",record)[0],"Unchanged")
            f.data = b"new audio"
            f.file_sizes["a.mp3"] = len(f.data)
            self.assertEqual(m.copy_one(f,p,"a.mp3",record)[0],"Updated")
            self.assertEqual((p/"a.mp3").read_bytes(),f.data)
            (p/"manual.mp3").write_bytes(b"manual")
            self.assertIn("Already on HA",m.copy_one(f,p,"manual.mp3",None)[0])
            self.assertEqual((p/"manual.mp3").read_bytes(),b"manual")
            f.active = True
            with self.assertRaises(RuntimeError):
                m.copy_one(f,p,"b.mp3",None)
            f.active = False
            # Missing Content-Length is normal; listing size must still match.
            f.file_sizes["b.mp3"] = len(f.data) + 10
            with self.assertRaisesRegex(ValueError,"Incomplete"):
                m.copy_one(f,p,"b.mp3",None)
            f.file_sizes["b.mp3"] = len(f.data)
            f.size = 100
            with self.assertRaisesRegex(ValueError,"size changed"):
                m.copy_one(f,p,"b.mp3",None)
            self.assertFalse((p/"b.mp3").exists())
            self.assertFalse(list(p.glob("*.part")))
            f.size = None
            self.assertEqual(m.copy_one(f,p,"b.mp3",None)[0],"Imported")
            self.assertEqual((p/"b.mp3").read_bytes(),f.data)
if __name__ == "__main__":
    unittest.main()
