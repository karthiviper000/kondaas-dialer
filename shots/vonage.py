# Stand-in for Vonage: one live call from a file; moving it makes the test phone ring from the company number.
import json,os,subprocess,threading
from http.server import *
class H(BaseHTTPRequestHandler):
    def out(s,b): d=json.dumps(b).encode(); s.send_response(200); s.send_header("content-type","application/json"); s.send_header("content-length",str(len(d))); s.end_headers(); s.wfile.write(d)
    def log_message(s,*a): pass
    def body(s): return s.rfile.read(int(s.headers.get("content-length") or 0)).decode()
    def do_POST(s): s.body(); s.out({"access_token":"t","expires_in":3600})
    def do_GET(s):
        live=json.load(open("/tmp/live.json")) if os.path.exists("/tmp/live.json") else []
        s.out({"_embedded":{"calls":live}} if s.path.split("?")[0].endswith("/calls") else {"_embedded":{"x":[]}})
    def do_PUT(s):
        b=s.body(); open("/tmp/put.log","a").write(b+"\n"); s.out({})
        threading.Timer(1.0,lambda: subprocess.run(["adb","emu","gsm","call",json.loads(b)["from"]["destination"][-10:]])).start()
ThreadingHTTPServer(("127.0.0.1",9009),H).serve_forever()
