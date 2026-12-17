import importlib.util
import tempfile
import unittest
from unittest.mock import patch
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

    def test_per_code_expiration(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"code.json"
            opts={"visitor_start_enabled":True,"fpp_address":"192.168.1.10","visitor_start_target":"Show"}
            def fake(host, endpoint, payload=None):
                return state()
            with patch.object(m.time, "time", return_value=1700000000):
                c=m.VisitorControl(opts,path,Path(tmp)/"import.json",fake)
                codes={key:c.generate(key,key) for key in ("1h","8h","24h","7d","30d","never")}
                default=c.generate("Default")
                self.assertEqual([r["expires"] for r in c.records],
                                 [1700000000+n for n in (3600,28800,86400,604800,2592000)]+[None,1700028800])
                for bad in ("", "0", "forever", None, 0, [], True):
                    with self.assertRaises(ValueError):
                        c.generate("Invalid",bad)
                self.assertEqual(len(c.records),7)
            with patch.object(m.time, "time", return_value=1700003600):
                restored=m.VisitorControl(opts,path,Path(tmp)/"import.json",fake)
                settings=restored.settings()
                self.assertIsNone(restored.find_code(settings,codes["1h"]))
                self.assertTrue(restored.find_code(settings,default))
                self.assertTrue(restored.find_code(settings,codes["never"]))
                self.assertEqual(restored.admin_codes()[-2]["expires"],"Never expires")
                self.assertTrue(restored.admin_codes()[-2]["permanent"])
                restored.refresh()
                self.assertEqual(len(restored.records),6)
            with patch.object(m.time, "time", return_value=1800000000):
                restored=m.VisitorControl(opts,path,Path(tmp)/"import.json",fake)
                restored.refresh()
                self.assertEqual(len(restored.admin_codes()),1)
                self.assertTrue(restored.find_code(restored.settings(),codes["never"]))
                self.assertTrue(restored.status()["canStart"])
                self.assertFalse(restored.find_code(restored.settings(),default))
                # Missing expiry is not a permanent code.
                record=restored.records[0]
                expires=record.pop("expires")
                self.assertFalse(restored.live_code(restored.settings()))
                record["expires"]=expires
                restored.revoke(record["id"])
                self.assertFalse(restored.live_code(restored.settings()))
                again=m.VisitorControl(opts,path,Path(tmp)/"import.json",fake)
                self.assertEqual(again.admin_codes(),[])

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


    def test_end_show_only_initiating_browser_and_same_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            opts={"visitor_start_enabled":True,"visitor_start_require_code":True,"visitor_end_enabled":True,
                  "fpp_address":"192.168.1.10","visitor_start_target":"Show"}
            calls=[]
            status=state()
            identity={"name":"","startTime":100,"scheduled":False}
            def fake(host, endpoint, payload=None):
                if endpoint=="/api/playlists":return ["Show"]
                if endpoint=="/api/fppd/status":return status
                if endpoint=="/api/player/status":return {"playlists":[dict(identity)]}
                if endpoint=="/api/command":calls.append(payload);return 200
                raise AssertionError(endpoint)
            c=m.VisitorControl(opts,Path(tmp)/"code.json",Path(tmp)/"import.json",fake)
            code=c.generate("Starter","never")
            token="A"*43
            other="B"*43
            c.refresh()
            self.assertEqual(c.start(code,token)[0],200)
            self.assertTrue(c.has_end_token(token))
            self.assertFalse(c.status(token)["canEnd"])
            status=state("playing","Show","both","a.mp3")
            identity.update(name="Show",startTime=101)
            c.refresh()
            self.assertTrue(c.status(token)["canEnd"])
            self.assertNotIn("canEnd",c.status())
            self.assertNotIn("canEnd",c.status(other))
            self.assertEqual(c.stop(other)[0],403)
            self.assertEqual(c.stop(code)[0],403)
            self.assertEqual(c.stop(token)[0],200)
            self.assertEqual(calls[-1],{"command":"Stop Gracefully","args":["false"]})
            self.assertEqual(c.status(token)["endState"],"requested")
            self.assertEqual(c.stop(token)[0],409)
            self.assertEqual(len(calls),2)
            status=state("stopping gracefully","Show","both","a.mp3")
            c.refresh()
            self.assertEqual(c.status(token)["endState"],"pending")
            self.assertIn("pending",c.admin_end_status())
            status=state()
            identity.update(name="")
            c.refresh()
            self.assertEqual(c.status(token)["endState"],"ended")
            self.assertEqual(c.stop(token)[0],409)
            self.assertEqual(len(calls),2)

    def test_end_show_fails_closed_on_revocation_or_replacement(self):
        for change in ("revoked","expired","new_run","disabled","no_code","start_disabled","scheduled","missing_identity"):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as tmp:
                opts={"visitor_start_enabled":True,"visitor_start_require_code":True,"visitor_end_enabled":True,
                      "fpp_address":"192.168.1.10","visitor_start_target":"Show"}
                calls=[]
                status=state()
                identity={"name":"","startTime":200,"scheduled":False}
                def fake(host, endpoint, payload=None):
                    if endpoint=="/api/playlists":return ["Show"]
                    if endpoint=="/api/fppd/status":return status
                    if endpoint=="/api/player/status":return {"playlists":[dict(identity)]} if identity else {}
                    if endpoint=="/api/command":calls.append(payload);return 200
                    raise AssertionError(endpoint)
                c=m.VisitorControl(opts,Path(tmp)/"code.json",Path(tmp)/"import.json",fake)
                code=c.generate()
                token="C"*43
                self.assertEqual(c.start(code,token)[0],200)
                status=state("playing","Show","both","a.mp3")
                identity.update(name="Show",startTime=201)
                c.refresh()
                self.assertTrue(c.status(token)["canEnd"])
                if change=="revoked":c.revoke()
                if change=="expired":c.records[0]["expires"]=0
                if change=="new_run":identity["startTime"]=202
                if change=="disabled":opts["visitor_end_enabled"]=False
                if change=="no_code":opts["visitor_start_require_code"]=False
                if change=="start_disabled":opts["visitor_start_enabled"]=False
                if change=="scheduled":identity["scheduled"]=True
                if change=="missing_identity":identity.clear()
                self.assertIn(c.stop(token)[0],(403,409))
                self.assertEqual(len(calls),1)

    def test_end_disabled_by_default_and_no_code_never_grants_stop(self):
        for opts_extra in ({},{"visitor_end_enabled":True,"visitor_start_require_code":False}):
            with tempfile.TemporaryDirectory() as tmp:
                opts={"visitor_start_enabled":True,"fpp_address":"192.168.1.10",
                      "visitor_start_target":"Show",**opts_extra}
                calls=[]
                def fake(host, endpoint, payload=None):
                    if endpoint=="/api/playlists":return ["Show"]
                    if endpoint=="/api/fppd/status":return state()
                    if endpoint=="/api/command":calls.append(payload);return 200
                    raise AssertionError("Unexpected FPP request: "+endpoint)
                c=m.VisitorControl(opts,Path(tmp)/"code.json",Path(tmp)/"import.json",fake)
                code=c.generate() if c.requires_code() else ""
                token="D"*43
                self.assertFalse(c.end_enabled())
                self.assertEqual(c.start(code,token)[0],200)
                self.assertFalse(c.has_end_token(token))
                self.assertEqual(c.stop(token)[0],403)
                self.assertEqual(len(calls),1)

if __name__=="__main__":
    unittest.main()
