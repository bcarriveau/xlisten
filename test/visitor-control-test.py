import importlib.util
import tempfile
import unittest
import json
import threading
import copy
from urllib.request import Request, urlopen
from urllib.parse import urlencode
from urllib.error import HTTPError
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


    def test_end_show_requires_original_code_and_same_run(self):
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
            other=c.generate("Other","never")
            c.refresh()
            self.assertEqual(c.start(code)[0],200)
            self.assertFalse(c.status()["canEnd"])
            status=state("playing","Show","both","a.mp3")
            identity.update(name="Show",startTime=101)
            c.refresh()
            public=c.status()
            self.assertTrue(public["canEnd"])
            run=public["endRunId"]
            self.assertEqual(len(run),24)
            self.assertEqual(c.status(),public)  # no browser credential
            self.assertNotIn("code",public)
            self.assertNotIn("code_id",public)
            self.assertNotIn("endToken",public)
            self.assertEqual(c.stop(other,run)[0],403)
            self.assertEqual(c.stop("",run)[0],403)
            self.assertEqual(c.stop(code,"a"*24)[0],409)
            self.assertEqual(len(calls),1)
            status=state("playing","Show","both","b.mp3")
            c.refresh()
            self.assertEqual(c.status()["endRunId"],run)  # next song, same show
            self.assertEqual(c.stop(code,run)[0],200)
            self.assertEqual(calls[-1],{"command":"Stop Gracefully","args":["false"]})
            self.assertEqual(c.status()["endState"],"requested")
            self.assertFalse(c.status()["canEnd"])
            self.assertEqual(c.stop(code,run)[0],409)
            self.assertEqual(len(calls),2)
            status=state("stopping gracefully","Show","both","b.mp3")
            c.refresh()
            self.assertEqual(c.status()["endState"],"pending")
            self.assertIn("pending",c.admin_end_status())
            status=state()
            identity.update(name="")
            c.refresh()
            self.assertFalse(c.status()["canEnd"])
            self.assertEqual(c.stop(code,run)[0],409)
            # Even the same code cannot use a stale dialog for a subsequent run.
            c.cooldown_until=0
            self.assertEqual(c.start(code)[0],200)
            status=state("playing","Show","both","a.mp3")
            identity.update(name="Show",startTime=102)
            c.refresh()
            self.assertNotEqual(c.status()["endRunId"],run)
            self.assertEqual(c.stop(code,run)[0],409)
            self.assertEqual(len(calls),3)

    def test_end_show_rate_limited_across_clients(self):
        with tempfile.TemporaryDirectory() as tmp:
            opts={"visitor_start_enabled":True,"visitor_start_require_code":True,"visitor_end_enabled":True,
                  "fpp_address":"192.168.1.10","visitor_start_target":"Show"}
            status=state()
            identity={"name":"","startTime":100,"scheduled":False}
            calls=[]
            def fake(host, endpoint, payload=None):
                if endpoint=="/api/playlists":return ["Show"]
                if endpoint=="/api/fppd/status":return status
                if endpoint=="/api/player/status":return {"playlists":[dict(identity)]}
                if endpoint=="/api/command":calls.append(payload);return 200
                raise AssertionError(endpoint)
            c=m.VisitorControl(opts,Path(tmp)/"code.json",Path(tmp)/"import.json",fake)
            code=c.generate()
            other=c.generate()
            with patch.object(m.time,"monotonic",return_value=1000):
                self.assertEqual(c.start(code)[0],200)
                status=state("playing","Show","both","a.mp3")
                identity.update(name="Show",startTime=101)
                c.refresh()
                run=c.status()["endRunId"]
                for _ in range(6):
                    self.assertEqual(c.stop(other,run)[0],403)
                self.assertEqual(c.stop(code,run)[0],429)
                self.assertEqual(len(calls),1)
                self.assertEqual(len(c.attempts),1) # not the start-code budget
            with patch.object(m.time,"monotonic",return_value=1061):
                self.assertEqual(c.stop(code,run)[0],200)

    def test_end_show_http_api_without_browser_token(self):
        with tempfile.TemporaryDirectory() as tmp:
            opts={"visitor_start_enabled":True,"visitor_start_require_code":True,"visitor_end_enabled":True,
                  "fpp_address":"192.168.1.10","visitor_start_target":"Show"}
            calls=[]
            status=state()
            identity={"name":"","startTime":20,"scheduled":False}
            def fake(host, endpoint, payload=None):
                if endpoint=="/api/playlists":return ["Show"]
                if endpoint=="/api/fppd/status":return status
                if endpoint=="/api/player/status":return {"playlists":[dict(identity)]}
                if endpoint=="/api/command":calls.append(payload);return 200
                raise AssertionError(endpoint)
            c=m.VisitorControl(opts,Path(tmp)/"code.json",Path(tmp)/"import.json",fake)
            code=c.generate()
            c.refresh()
            server=m.ThreadingHTTPServer(("127.0.0.1",0),m.visitor_handler(c))
            thread=threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            def call(path, payload=None):
                url="http://127.0.0.1:"+str(server.server_port)+path
                req=Request(url,data=json.dumps(payload).encode() if payload is not None else None,
                            headers={"Content-Type":"application/json"})
                try:
                    with urlopen(req,timeout=3) as response:
                        return response.status,json.load(response)
                except HTTPError as response:
                    return response.code,json.load(response)
            try:
                result,data=call("/visitor/start",{"code":code})
                self.assertEqual(result,200)
                self.assertEqual(set(data),{"message"})
                self.assertEqual(call("/visitor/activity")[0],404)
                status=state("playing","Show","both","a.mp3")
                identity.update(name="Show",startTime=21)
                c.refresh()
                result,data=call("/visitor/status")
                self.assertEqual(result,200)
                self.assertTrue(data["canEnd"])
                run=data["endRunId"]
                self.assertEqual(call("/visitor/end",{})[0],400)
                self.assertEqual(call("/visitor/end",{"code":code})[0],400)
                self.assertEqual(call("/visitor/end",{"code":code,"runId":run,"extra":"x"})[0],400)
                self.assertEqual(call("/visitor/end",{"code":code,"runId":run})[0],200)
                self.assertEqual(call("/visitor/end",{"code":code,"runId":run})[0],409)
                self.assertEqual(len(calls),2)
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=3)

    def test_end_show_fails_closed_on_revocation_or_replacement(self):
        for change in ("revoked","expired","new_run","disabled","no_code","start_disabled","scheduled","missing_identity","paused","remote","nested","restart"):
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
                self.assertEqual(c.start(code)[0],200)
                status=state("playing","Show","both","a.mp3")
                identity.update(name="Show",startTime=201)
                c.refresh()
                self.assertTrue(c.status()["canEnd"])
                run=c.status()["endRunId"]
                if change=="revoked":c.revoke()
                if change=="expired":c.records[0]["expires"]=0
                if change=="new_run":identity["startTime"]=202
                if change=="disabled":opts["visitor_end_enabled"]=False
                if change=="no_code":opts["visitor_start_require_code"]=False
                if change=="start_disabled":opts["visitor_start_enabled"]=False
                if change=="scheduled":identity["scheduled"]=True
                if change=="missing_identity":identity.clear()
                if change=="paused":status=state("paused","Show","both","a.mp3")
                if change=="remote":status["mode_name"]="remote"
                if change=="nested":status["breadcrumbs"]=["Show"]
                if change=="restart":c=m.VisitorControl(opts,Path(tmp)/"code.json",Path(tmp)/"import.json",fake)
                self.assertEqual(c.stop(code,run)[0],409)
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
                self.assertFalse(c.end_enabled())
                self.assertEqual(c.start(code)[0],200)
                self.assertFalse(c.status().get("canEnd",False))
                self.assertEqual(c.stop(code,"a"*24)[0],409)
                self.assertEqual(len(calls),1)

class SkipTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.opts={"visitor_start_enabled":True,"visitor_start_require_code":True,
                   "visitor_skip_enabled":True,"visitor_end_enabled":True,
                   "fpp_address":"192.168.1.10","visitor_start_target":"Show"}
        self.calls=[]
        self.clock=1000
        clock=patch.object(m.time,"monotonic",lambda:self.clock)
        clock.start()
        self.addCleanup(clock.stop)
        self.status=state()
        self.player={"name":"","startTime":100,"scheduled":False}
        self.final_status=None
        self.fail_command=False
        self.c=m.VisitorControl(self.opts,Path(self.tmp.name)/"code.json",Path(self.tmp.name)/"import.json",self.fake)
        self.code=self.c.generate("Neighbor")
        self.other=self.c.generate("Other")
        self.assertNotEqual(self.code,self.other)

    def fake(self, host, endpoint, payload=None):
        if endpoint=="/api/playlists":return ["Show"]
        if endpoint=="/api/fppd/status":return copy.deepcopy(self.status)
        if endpoint=="/api/player/status":
            if self.final_status is not None:
                self.status=self.final_status
                self.final_status=None
            return {"playlists":[copy.deepcopy(self.player)]}
        if endpoint=="/api/command":
            self.calls.append(payload)
            if self.fail_command:raise OSError("lost response")
            return 200
        raise AssertionError(endpoint)

    def play(self,index=1,elapsed=15,remaining=60,plays=1):
        entries=[{"type":"both","enabled":1,"media":{"type":"media","mediaName":song,"fileMode":"single"},
                  "playCount":plays if i==index else 0,"isPlaying":int(i==index)}
                 for i,song in enumerate(["a.mp3","b.mp3","c.mp3"],1)]
        song=entries[index-1]["media"]["mediaName"]
        self.status=state("playing","Show","both",song)
        self.status.update(seconds_played=elapsed,seconds_remaining=remaining,current_sequence=song+".fseq")
        self.status["current_playlist"].update(index=index,count=3)
        self.player.update(name="Show",startTime=101,scheduled=False,position=index,
                           details={"name":"Show","currentEntry":copy.deepcopy(entries[index-1]),
                                    "leadIn":[],"mainPlaylist":entries,"leadOut":[],"repeat":0,"loopCount":0})
        self.c.refresh()

    def start(self):
        self.assertEqual(self.c.start(self.code)[0],200)
        self.assertFalse(self.c.status().get("canSkip"))
        self.play()
        info=self.c.status()
        self.assertTrue(info["canSkip"],info)
        self.assertEqual(info["skipCurrentSong"],"a.mp3")
        self.assertEqual(info["skipNextSong"],"b.mp3")
        self.assertNotIn(self.code,str(info))
        return info["skipRunId"],info["skipTrackId"]

    def test_activity_persistence_and_privacy(self):
        run,track=self.start()
        self.assertEqual(self.c.skip(self.other,run,track)[0],403)
        self.assertEqual(self.c.skip(self.code,run,track)[0],200)
        self.play(2)
        self.assertEqual(self.c.stop(self.code,run)[0],200)
        self.assertEqual(self.c.stop(self.code,run)[0],409)
        entries=self.c.admin_activity()["entries"]
        self.assertEqual([e["action"] for e in entries],["end","skip","start"])
        self.assertTrue(all(e["result"]=="acknowledged" and e["label"]=="Neighbor" for e in entries))
        self.assertEqual({e["key"] for e in entries},{self.c.admin_codes()[0]["activity_key"]})
        self.assertTrue(all(set(e)=={"time","label","key","action","result"} for e in entries))
        self.assertEqual(self.c.activity_path.stat().st_mode & 0o777,0o600)
        self.assertNotIn("visitorActivity",self.c.status())
        self.assertNotIn("Neighbor",json.dumps(self.c.status()))
        self.c.revoke()
        restored=m.VisitorControl(self.opts,self.c.path,self.c.import_path,self.fake)
        self.assertEqual(restored.admin_codes(),[])
        self.assertEqual(restored.admin_activity()["entries"],entries)
        restored.clear_activity()
        again=m.VisitorControl(self.opts,self.c.path,self.c.import_path,self.fake)
        self.assertEqual(again.admin_activity(),{"entries":[],"storageWarning":False})

    def test_activity_unconfirmed_and_bounded(self):
        with patch.object(m,"MAX_ACTIVITY",2):
            run,track=self.start()
            self.fail_command=True
            self.assertEqual(self.c.skip(self.code,run,track)[0],503)
            self.assertEqual(self.c.admin_activity()["entries"][0]["result"],"unconfirmed")
            self.fail_command=False
            self.play(2)
            self.assertEqual(self.c.stop(self.code,run)[0],200)
            entries=self.c.admin_activity()["entries"]
            self.assertEqual([(e["action"],e["result"]) for e in entries],
                             [("end","acknowledged"),("skip","unconfirmed")])
            restored=m.VisitorControl(self.opts,self.c.path,self.c.import_path,self.fake)
            self.assertEqual(restored.admin_activity()["entries"],entries)

    def test_activity_storage_error_does_not_change_command_result(self):
        with patch.object(m,"atomic_json",side_effect=OSError("disk full")):
            self.assertEqual(self.c.start(self.code)[0],200)
            self.assertTrue(self.c.admin_activity()["storageWarning"])
            self.assertEqual(self.c.admin_activity()["entries"][0]["result"],"acknowledged")
            with self.assertRaises(ValueError):
                self.c.clear_activity()
            self.assertEqual(len(self.c.admin_activity()["entries"]),1)
        self.c.clear_activity()
        self.assertEqual(self.c.admin_activity(),{"entries":[],"storageWarning":False})
        self.assertTrue(self.c.live_code(self.c.settings()))

    def test_activity_public_start_without_code(self):
        self.opts["visitor_start_require_code"]=False
        self.assertEqual(self.c.start("")[0],200)
        entry=self.c.admin_activity()["entries"][0]
        self.assertEqual((entry["label"],entry["key"],entry["action"]),("Public (no code)","","start"))

    def test_admin_activity_ingress_and_csrf(self):
        self.start()
        importer_spec=importlib.util.spec_from_file_location("importer",Path(__file__).resolve().parents[1]/"phonesync/rootfs/usr/local/bin/playlist-import.py")
        importer=importlib.util.module_from_spec(importer_spec)
        importer_spec.loader.exec_module(importer)
        app=importer.App(self.tmp.name,Path(self.tmp.name)/"state.json")
        app.visitor=self.c
        server=importer.ThreadingHTTPServer(("127.0.0.1",0),importer.handler(app))
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        base="http://127.0.0.1:"+str(server.server_port)
        def get_status():
            with urlopen(base+"/?status=1",timeout=3) as response:
                return json.load(response)
        def clear(csrf):
            req=Request(base+"/",data=urlencode({"action":"visitor-clear-activity","csrf":csrf}).encode())
            with urlopen(req,timeout=3) as response:
                return response.read().decode()
        try:
            # Direct non-Supervisor requests must not see the log.
            with self.assertRaises(HTTPError) as denied:
                get_status()
            self.assertEqual(denied.exception.code,403)
            with patch.object(importer,"SUPERVISOR","127.0.0.1"):
                self.assertEqual(get_status()["visitorActivity"]["entries"][0]["label"],"Neighbor")
                with urlopen(base+"/",timeout=3) as response:
                    page=response.read().decode()
                self.assertIn("Visitor Activity",page)
                self.assertIn("Key ref:",page)
                with self.assertRaises(HTTPError) as denied:
                    clear("wrong")
                self.assertEqual(denied.exception.code,403)
                self.assertEqual(len(get_status()["visitorActivity"]["entries"]),1)
                self.assertIn("Visitor Activity",clear(app.token))
                self.assertEqual(get_status()["visitorActivity"]["entries"],[])
                self.assertEqual(len(self.c.admin_codes()),2)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)

    def test_authorized_next_and_stale_tokens(self):
        run,track=self.start()
        self.c.refresh()
        self.assertEqual(self.c.status()["skipTrackId"],track)
        self.assertEqual(self.c.skip(self.other,run,track)[0],403)
        self.assertEqual(self.c.skip(self.code,run,track)[0],200)
        self.assertEqual(self.calls[-1],{"command":"Next Playlist Item","args":[]})
        self.assertEqual(self.c.status()["skipState"],"requested")
        self.assertFalse(self.c.status()["canEnd"])
        self.assertEqual(self.c.skip(self.code,run,track)[0],409)
        self.assertEqual(self.c.stop(self.code,run)[0],409)
        self.play(2)
        self.assertEqual(self.c.status()["skipState"],"confirmed")
        self.assertFalse(self.c.status()["canSkip"])
        self.assertTrue(self.c.status()["canEnd"])
        self.clock+=9
        self.c.refresh()
        info=self.c.status()
        self.assertTrue(info["canSkip"])
        self.assertNotEqual(info["skipTrackId"],track)
        self.assertEqual(self.c.skip(self.code,run,track)[0],409)
        self.assertEqual(len(self.calls),2)
        self.assertEqual(self.c.stop(self.code,run)[0],200)
        self.assertFalse(self.c.status()["canSkip"])

    def test_lost_response_blocks_same_item(self):
        run,track=self.start()
        self.fail_command=True
        self.assertEqual(self.c.skip(self.code,run,track)[0],503)
        self.clock+=16
        self.c.refresh()
        self.assertEqual(self.c.status()["skipState"],"unconfirmed")
        self.assertFalse(self.c.status()["canSkip"])
        self.assertEqual(self.c.skip(self.code,run,track)[0],409)
        self.assertEqual(len(self.calls),2)
        self.play(2)
        self.assertTrue(self.c.status()["canSkip"])

    def test_fresh_status_race_and_revoked_code(self):
        run,track=self.start()
        self.final_status=copy.deepcopy(self.status)
        self.final_status["seconds_remaining"]=2
        self.assertEqual(self.c.skip(self.code,run,track)[0],409)
        self.assertEqual(len(self.calls),1)
        self.play(1)
        info=self.c.status()
        self.c.revoke()
        self.assertEqual(self.c.skip(self.code,run,info["skipTrackId"])[0],409)
        self.assertEqual(len(self.calls),1)

    def test_safe_adjacency_and_identity(self):
        run,track=self.start()
        for change in ("command","disabled","dynamic","play_once","finite_repeat","lead_out","last","short","paused","remote","scheduled","new_run","unknown_position","unknown_count","missing_play_count","same_song"):
            with self.subTest(change=change):
                self.play()
                details=self.player["details"]
                next_item=details["mainPlaylist"][1]
                if change=="command":next_item["type"]="command"
                if change=="disabled":next_item["enabled"]=0
                if change=="dynamic":next_item["media"]["fileMode"]="random"
                if change=="play_once":next_item["playOnce"]=1
                if change=="finite_repeat":details.update(repeat=1,loopCount=2)
                if change=="lead_out":details["leadOut"]=details["mainPlaylist"][1:];details["mainPlaylist"]=details["mainPlaylist"][:1]
                if change=="last":self.play(3)
                if change=="short":self.status["seconds_remaining"]=7
                if change=="paused":self.status["status_name"]="paused"
                if change=="remote":self.status["mode_name"]="remote"
                if change=="scheduled":self.player["scheduled"]=True
                if change=="new_run":self.player["startTime"]=102
                if change=="unknown_position":self.player["position"]=2
                if change=="unknown_count":self.status["current_playlist"]["count"]=5
                if change=="missing_play_count":details["currentEntry"].pop("playCount")
                if change=="same_song":next_item["media"]["mediaName"]="a.mp3"
                self.assertIsNone(m.skip_candidate(m.song_snapshot(self.status,self.player)) if change!="new_run" else None)
        self.play()
        self.player["startTime"]=102
        self.assertEqual(self.c.skip(self.code,run,track)[0],409)
        self.assertEqual(len(self.calls),1)

    def test_skip_only(self):
        self.opts["visitor_end_enabled"]=False
        run,track=self.start()
        self.assertFalse(self.c.status().get("canEnd"))
        self.assertEqual(self.c.stop(self.code,run)[0],409)
        self.assertEqual(self.c.skip(self.code,run,track)[0],200)

    def test_start_rearms_after_natural_end_or_graceful_stop(self):
        for static in ("","Static"):
            with self.subTest(static=static):
                # A fresh controller simulates a separate show without restarting
                # the visitor's page. Retain the real cooldown and code records.
                self.opts["visitor_static_playlist"]=static
                self.c=m.VisitorControl(self.opts,Path(self.tmp.name)/"code.json",Path(self.tmp.name)/"import.json",self.fake)
                self.clock+=150
                self.status=state()
                self.player={"name":"","startTime":100,"scheduled":False}
                self.code=self.c.generate()
                self.c.refresh()
                self.assertTrue(self.c.status()["canStart"])
                self.assertEqual(self.c.start(self.code)[0],200)
                self.play()
                run=self.c.status()["endRunId"]
                self.assertFalse(self.c.status()["canStart"])
                if static:
                    self.assertEqual(self.c.stop(self.code,run)[0],200)
                    self.status["status_name"]="stopping gracefully"
                    self.c.refresh()
                    self.assertFalse(self.c.status()["canStart"])
                    self.assertNotEqual(self.c.status().get("reason"),"cooldown")
                self.clock+=20
                self.status=state("playing","Static","sequence") if static else state()
                self.player={"name":static,"startTime":102 if static else 101,"scheduled":False}
                self.c.refresh()
                info=self.c.status()
                self.assertFalse(info["canEnd"])
                self.assertFalse(info["canSkip"])
                self.assertFalse(info["canStart"])
                self.assertEqual(info["reason"],"cooldown")
                self.assertEqual(info["retryAfterSeconds"],100)
                self.assertEqual(self.c.start(self.code)[0],409)
                self.clock+=100
                self.c.refresh()
                self.assertTrue(self.c.status()["canStart"])
                self.assertNotIn("retryAfterSeconds",self.c.status())
                self.assertEqual(self.c.start(self.code)[0],200)

    def test_rearm_waits_for_actual_eligibility(self):
        self.start()
        self.status=state("playing","Other","sequence")
        self.player.update(name="Other",startTime=102,scheduled=True)
        self.clock+=150
        self.c.refresh()
        self.assertFalse(self.c.status()["canStart"])
        self.assertNotIn("retryAfterSeconds",self.c.status())
        self.status=state()
        self.c.refresh()
        self.assertTrue(self.c.status()["canStart"])
        self.c.revoke()
        self.assertFalse(self.c.status()["canStart"])

    def test_natural_transition_invalidates_open_confirmation(self):
        run,track=self.start()
        self.play(2)
        self.assertTrue(self.c.status()["canSkip"])
        self.assertEqual(self.c.skip(self.code,run,track)[0],409)
        self.assertEqual(len(self.calls),1)
        old=self.c.status()["skipTrackId"]
        self.play(2,elapsed=0,plays=2)
        self.assertNotEqual(self.c.status()["skipTrackId"],old)

if __name__=="__main__":
    unittest.main()
