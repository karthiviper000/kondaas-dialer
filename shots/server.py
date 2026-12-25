import json,time,datetime as D
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
U={"id":2,"name":"yazhini","username":"tnts1","role":"staff","extension":"464","mobile":"+919245805131","vonage_number":"+918925871393","status":"available"}
C=[{"phone":"+9190000%05d"%(11111+i*1357),"name":n} for i,n in enumerate(["Anitha Solar Site","Bala Kumar","Deepa Residency","Ganesh Traders","Karthik R","Lakshmi Mills","Meena S","Prakash Homes","Ravi Kumar","Suresh Babu"])]
now=D.datetime.utcnow()
R=[{"id":str(100+i),"direction":"inbound" if i%2 else "outbound","caller":C[i]["phone"] if i%2 else "464","dialled":"918925871393" if i%2 else C[i]["phone"],"started_at":(now-D.timedelta(minutes=37*(i+1))).strftime("%Y-%m-%dT%H:%M:%S.000Z"),"duration_s":[118,42,305,67,190,24,88][i],"customer_name":C[i]["name"]} for i in range(7)]
class H(BaseHTTPRequestHandler):
    def go(s):
        n=int(s.headers.get("content-length") or 0); s.rfile.read(n); p=s.path; print(s.command,p,flush=True); st=200
        if p=="/api/me" and not s.headers.get("authorization"): st,b=401,{"error":"Please sign in"}
        elif "bootstrap" in p: b={"user":U,"config":{"callbackAvailable":True},"customers":C}
        elif p.endswith("/recordings"): b={"recordings":R}
        elif p.endswith("/call"): time.sleep(5); b={"mode":"dialin","dial":"08925871393","customer":""}
        else: b={"ok":True,"user":U}
        d=json.dumps(b).encode(); s.send_response(st); s.send_header("content-type","application/json"); s.send_header("content-length",str(len(d))); s.end_headers(); s.wfile.write(d)
    do_GET=do_POST=do_PUT=go
    def log_message(s,*a): pass
ThreadingHTTPServer(("0.0.0.0",8080),H).serve_forever()
