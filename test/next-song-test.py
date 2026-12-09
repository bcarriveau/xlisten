import importlib.util
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("lookahead",Path(__file__).resolve().parents[1]/"phonesync/rootfs/usr/local/bin/next-song.py")
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

def item(name):
    return {"type":"both","media":{"type":"media","mediaName":name,"fileMode":"single"}}

class Tests(unittest.TestCase):
    def test_live_shuffle(self):
        status={"status_name":"playing","current_playlist":{"playlist":"Show","index":"1","count":"3","type":"both"},"current_song":"c.mp3","seconds_remaining":"20"}
        live={"name":"Show","random":2,"mainPlaylist":[item("c.mp3"),item("a.mp3"),item("b.mp3")]}
        self.assertEqual(m.resolve(status,live,30)["next"],"a.mp3")
        self.assertEqual(m.resolve(status,live,10),{})
        status["current_playlist"]["index"]="2"
        self.assertEqual(m.resolve(status,live,30),{})
        status["current_playlist"]["index"]="3"
        status["current_song"]="b.mp3"
        self.assertEqual(m.resolve(status,live,30),{})
    def test_repeat_wrap(self):
        status={"status_name":"playing","repeat_mode":1,"current_playlist":{"playlist":"Show","index":"3","count":"4","type":"both"},"current_song":"b.mp3","seconds_remaining":"20"}
        live={"name":"Show","repeat":1,"random":0,"loop":0,"loopCount":0,"leadIn":[item("intro.mp3")],"mainPlaylist":[item("a.mp3"),item("b.mp3")],"leadOut":[item("out.mp3")]}
        self.assertEqual(m.resolve(status,live,30)["next"],"a.mp3")
        live["random"]=2
        self.assertEqual(m.resolve(status,live,30),{})
        live["random"]=1
        self.assertEqual(m.resolve(status,live,30)["next"],"a.mp3")
        live["loopCount"]=1
        self.assertEqual(m.resolve(status,live,30),{})
    def test_ambiguous(self):
        status={"status_name":"playing","current_playlist":{"playlist":"Show","index":"1","count":"2","type":"both"},"current_song":"c.mp3","seconds_remaining":"20"}
        live={"name":"Show","mainPlaylist":[item("c.mp3"),{"type":"dynamic"}]}
        self.assertEqual(m.resolve(status,live,30),{})
        live["mainPlaylist"][1]=item("../bad.mp3")
        self.assertEqual(m.resolve(status,live,30),{})
        live["mainPlaylist"][1]=item("a.mp3")
        status["status_name"]="stopping gracefully"
        self.assertEqual(m.resolve(status,live,30),{})

if __name__=="__main__":
    unittest.main()
