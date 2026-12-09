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
            self.assertEqual(c.admin_codes()[0]["code"],code)
            self.assertEqual(path.stat().st_mode & 0o777,0o600)
            self.assertNotIn(code,str(c.status()))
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

    def test_optional_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"code.json"
            calls=[]
            status=state("playing","Static","both","background.mp3")
            def fake(host, endpoint, payload=None):
                if endpoint=="/api/playlists":return ["Show"]
                if endpoint=="/api/fppd/status":return status
                calls.append(payload)
                return 200
            opts={"visitor_start_enabled":True,"fpp_address":"192.168.1.10","visitor_start_target":"Show","visitor_static_playlist":"Static"}
            c=m.VisitorControl(opts,path,Path(tmp)/"import.json",fake)
            c.refresh()
            self.assertTrue(c.status()["requireCode"])
            self.assertFalse(c.status()["canStart"])
            self.assertEqual(c.start("")[0],403)
            opts["visitor_start_require_code"]=False
            c.refresh()
            self.assertFalse(c.status()["requireCode"])
            self.assertTrue(c.status()["canStart"])
            status=state("playing","Show","both","a.mp3")
            self.assertEqual(c.start("")[0],409)
            status=state("playing","Static","command")
            self.assertEqual(c.start("")[0],200)
            self.assertEqual(c.start("")[0],409)
            self.assertEqual(len(calls),1)
            opts["visitor_start_require_code"]=True
            c.refresh()
            self.assertFalse(c.status()["canStart"])
            self.assertEqual(c.start("")[0],403)

    def test_multiple_codes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"code.json"
            opts={"visitor_start_enabled":True,"fpp_address":"192.168.1.10","visitor_start_target":"Show"}
            c=m.VisitorControl(opts,path,Path(tmp)/"import.json")
            a=c.generate("Alice")
            b=c.generate("Bob")
            self.assertNotEqual(a,b)
            self.assertEqual([r["label"] for r in c.admin_codes()],["Alice","Bob"])
            restored=m.VisitorControl(opts,path,Path(tmp)/"import.json")
            self.assertEqual([r["code"] for r in restored.admin_codes()],[a,b])
            settings=restored.settings()
            self.assertTrue(restored.find_code(settings,a))
            self.assertTrue(restored.find_code(settings,b))
            restored.revoke(restored.admin_codes()[0]["id"])
            self.assertIsNone(restored.find_code(settings,a))
            self.assertTrue(restored.find_code(settings,b))
            restored.records[0]["expires"]=0
            self.assertFalse(restored.live_code(settings))
            self.assertEqual(restored.admin_codes(),[])
            restored.revoke()
            self.assertEqual(restored.records,[])

    def test_legacy_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"code.json"
            opts={"visitor_start_enabled":True,"fpp_address":"192.168.1.10","visitor_start_target":"Show"}
            c=m.VisitorControl(opts,path,Path(tmp)/"import.json")
            salt=m.secrets.token_hex(24)
            m.atomic_json(path,{"scope":c.scope(c.settings()),"expires":int(m.time.time())+600,"salt":salt,"digest":c.digest("012345",salt)})
            restored=m.VisitorControl(opts,path,Path(tmp)/"import.json")
            self.assertTrue(restored.find_code(restored.settings(),"012345"))
            self.assertEqual(restored.admin_codes()[0]["code"],"")
            new=restored.generate("New")
            self.assertTrue(restored.find_code(restored.settings(),"012345"))
            self.assertTrue(restored.find_code(restored.settings(),new))
            self.assertEqual(len(restored.admin_codes()),2)

if __name__=="__main__":
    unittest.main()
