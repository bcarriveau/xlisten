import importlib.util
import tempfile
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("visitor",Path(__file__).resolve().parents[1]/"phonesync/rootfs/usr/local/bin/visitor_control.py")
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

def state(status="idle", playlist="", kind="", song=""):
    return {"mode_name":"player","status":0 if status=="idle" else 1,"status_name":status,"current_playlist":{"playlist":playlist,"type":kind},"current_song":song}

class Tests(unittest.TestCase):
    def test_guard(self):
        self.assertEqual(m.classify(state()),"ready")
        self.assertEqual(m.classify(state("playing","Show","both","a.mp3")),"running")
        self.assertEqual(m.classify(state("playing","Static","sequence"),"Static"),"ready")
        for kind, song in (("both","background.mp3"),("media","background.mp3"),("command",""),("pause",""),("","")):
            self.assertEqual(m.classify(state("playing","Static",kind,song),"Static"),"ready")
        self.assertEqual(m.classify(dict(state("playing","Static","both","background.mp3"), mode_name="master"),"Static"),"ready")
        self.assertEqual(m.classify(dict(state("playing","Static","sequence"), global_pause={"active":True}),"Static"),"ready")
        self.assertEqual(m.classify(dict(state("playing","Static","sequence"), breadcrumbs=["Show"]),"Static"),"running")
        self.assertEqual(m.classify(dict(state("playing","Static","sequence"), mode_name="remote"),"Static"),"unavailable")
        self.assertEqual(m.classify(state("playing","Static typo","both","a.mp3"),"Static"),"running")
        self.assertEqual(m.classify(state("playing","Show","command"),"Static"),"running")
        self.assertEqual(m.classify(state("playing","Other","sequence"),"Static"),"running")
        self.assertEqual(m.classify(state("paused","Static","sequence"),"Static"),"busy")
        self.assertEqual(m.classify({}),"unavailable")

    def test_code_and_start(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"code.json"
            calls=[]
            status=state()
            def fake(host, endpoint, payload=None):
                if endpoint=="/api/playlists":return ["Show"]
                if endpoint=="/api/fppd/status":return status
                calls.append(payload)
                return 200
            opts={"visitor_start_enabled":True,"fpp_address":"192.168.1.10","visitor_start_target":"Show","visitor_static_playlist":"Static"}
            c=m.VisitorControl(opts,path,Path(tmp)/"import.json",fake)
            code=c.generate()
            self.assertNotIn('"'+code+'"',path.read_text())
            c.refresh()
            self.assertTrue(c.status()["canStart"])
            wrong="000000" if code!="000000" else "111111"
            self.assertEqual(c.start(wrong)[0],403)
            status=state("playing","Show","both","a.mp3")
            self.assertEqual(c.start(code)[0],409)
            self.assertEqual(calls,[])
            status=state("playing","Static","both","background.mp3")
            c.refresh()
            self.assertTrue(c.status()["canStart"])
            self.assertEqual(c.start(code)[0],200)
            self.assertEqual(calls,[{"command":"Start Playlist","args":["Show","false","true"]}])
            self.assertEqual(c.start(code)[0],409)
            restored=m.VisitorControl(opts,path,Path(tmp)/"import.json",fake)
            self.assertTrue(restored.live_code(restored.settings()))
            restored.revoke()
            self.assertEqual(restored.start(code)[0],403)

if __name__=="__main__":
    unittest.main()
