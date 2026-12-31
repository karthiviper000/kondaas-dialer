import subprocess as S,json,re,time,os,sqlite3,urllib.request as U
P="com.kondaas.dialer"; O="/tmp/shots"; os.makedirs(O,exist_ok=True)
def sh(*a): return S.run(["adb",*a],capture_output=True,timeout=90)
def shell(c): return sh("shell",c).stdout.decode(errors="replace")
def shot(n): open(f"{O}/{n}.png","wb").write(sh("exec-out","screencap","-p").stdout); print("shot",n,flush=True)
import html
def dump(): shell("uiautomator dump /sdcard/u.xml"); return html.unescape(re.sub("&quot;|&lt;|&gt;|&amp;","",shell("cat /sdcard/u.xml")))
def tap(t,f="text"):
    for _ in range(5):
        for g in re.findall(r'<node [^>]*>',dump()):
            if (f=="id" and f'resource-id="{P}:id/{t}"' in g) or (f=="text" and re.search(f'text="{re.escape(t)}"',g,re.I)):
                a=list(map(int,re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',g).groups())); shell(f"input tap {(a[0]+a[2])//2} {(a[1]+a[3])//2}"); time.sleep(1); return True
        time.sleep(1)
    print("NOT FOUND",t,flush=True); return False
def fill(i,v): tap(i,"id"); shell("input keyevent KEYCODE_MOVE_END"); shell("input keyevent "+" ".join(["67"]*20)); shell(f"input text {v}"); time.sleep(.5)
def texts(): return [x for x in re.findall(r'text="([^"]+)"',dump())]
def post(p,b,t=None):
    r=U.Request("http://localhost:8080"+p,json.dumps(b).encode(),{"content-type":"application/json",**({"authorization":"Bearer "+t} if t else {})}); return json.load(U.urlopen(r))
db=sqlite3.connect("/tmp/sw/data/switch.db",timeout=10); db.execute("insert into rollout(extension,name,number) values('501','ANU','+918000000501')"); db.commit()
adm=post("/api/login",{"username":"admin","password":"test12345"})["token"]
A=post("/api/people/add",{"text":"Ravi Kumar\nMeena S\nSuresh","team":"Stores"},adm)["added"]; ravi,meena=A[0],A[1]
db.execute("update staff set extension='501',vonage_number='+918000000501' where username='suresh'"); db.commit()
mt=post("/api/login",{**meena,"kind":"app"})["token"]
def get(p,t): return json.load(U.urlopen(U.Request("http://localhost:8080"+p,headers={"authorization":"Bearer "+t})))
st=post("/api/login",{**A[2],"kind":"app"})["token"]
def raw(p,data,t): return json.load(U.urlopen(U.Request("http://localhost:8080"+p,data,{"authorization":"Bearer "+t})))
def pt(p,b,t,m="POST"): return json.load(U.urlopen(U.Request("http://localhost:8080"+p,json.dumps(b).encode(),{"content-type":"application/json","authorization":"Bearer "+t},method=m)))
print(sh("install","-r","-g","app/build/outputs/apk/debug/app-debug.apk").stdout.decode())
go=lambda: shell(f"monkey -p {P} -c android.intent.category.LAUNCHER 1")
def at(g): a=list(map(int,re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',g).groups())); return (a[0]+a[2])//2,(a[1]+a[3])//2
def desc(d,long=False):
    for _ in range(4):
        for g in re.findall(r'<node [^>]*>',dump()):
            if re.search(f'content-desc="{re.escape(d)}'+('"' if d=="Send" else ''),g): x,y=at(g); shell(f"input swipe {x} {y} {x} {y} 900" if long else f"input tap {x} {y}"); time.sleep(1.5); return True
        time.sleep(1)
    print("NO DESC",d,flush=True); return False
def hold(t):
    for g in re.findall(r'<node [^>]*>',dump()):
        if f'text="{t}' in g: x,y=at(g); shell(f"input swipe {x} {y} {x} {y} 900"); time.sleep(1.5); return True
    print("NO HOLD",t); return False
def field(h,v):
    for g in re.findall(r'<node [^>]*>',dump()):
        if 'android.widget.EditText' in g and h in g: x,y=at(g); shell(f"input tap {x} {y}"); time.sleep(.7); shell(f"input text '{v}'"); time.sleep(.4); return True
    print("NO FIELD",h); return False
# phone picture library: one photo
import struct,zlib
W,H=1200,900; rows=b"".join(b"\0"+b"".join(bytes((120+y//9,170,225)) if y<520 else bytes((50,110+(y%60),70)) for x in range(W)) for y in range(H))
png=b"\x89PNG\r\n\x1a\n"+b"".join(struct.pack(">I",len(d))+t+d+struct.pack(">I",zlib.crc32(t+d)) for t,d in ((b"IHDR",struct.pack(">IIBBBBB",W,H,8,2,0,0,0)),(b"IDAT",zlib.compress(rows,6)),(b"IEND",b""))); open("/tmp/site.png","wb").write(png)
shell("settings put global hide_error_dialogs 1"); shell("am force-stop com.google.android.apps.nexuslauncher"); time.sleep(15); go(); time.sleep(12)
if "Username" not in texts(): shell("input keyevent 4"); go(); time.sleep(5)
fill("username",ravi["username"]); fill("password",ravi["password"]); shell("input keyevent 111"); tap("signIn","id"); time.sleep(7)
db.execute("insert into rollout(extension,name,number) values('502','RAVI','+918000000502')"); db.execute("insert or replace into customers(phone,name) values('+916379653963','Ravi Textiles')"); db.commit()
sid=[x["id"] for x in get("/api/staff",adm) if x["username"]==ravi["username"]][0]; pt(f"/api/staff/{sid}",{"extension":"502","vonage_number":"+918000000502","mobile":"9000011111"},adm,"PUT")
print("rule:",db.execute("select id,match_number,enabled,when_mode from rules").fetchall()); db.execute("update rules set enabled=1,when_mode='always' where match_number='502'"); db.commit()
shell(f"am force-stop {P}"); go(); time.sleep(6); shell(f"am force-stop {P}"); go(); time.sleep(7); print("ask:",texts()[:4]); shot("1_ask"); tap("Continue"); time.sleep(3); print("system page:",texts()[:8]); shot("2_system")
shell(f"appops set {P} SYSTEM_ALERT_WINDOW allow"); shell("input keyevent 4"); time.sleep(1); shell("input keyevent 4"); shell(f"dumpsys deviceidle whitelist +{P}")
n=0
def ring(name,secs=7):
    global n; n+=1; json.dump([{"call_id":f"K{n}","direction":"INBOUND","status":"ringing","from_number":"916379653963","to_number":"918000000502","extension":"502"}],open("/tmp/live.json.tmp","w")); os.replace("/tmp/live.json.tmp","/tmp/live.json"); t0=time.time(); time.sleep(secs); shot(name); print(name,"windows:",len(re.findall(r"Window #\d+ Window\{\w+ u0 "+P+r"\}",shell("dumpsys window windows"))),"| notif:",[x for x in re.findall(r'android.(?:title|text)=\S+ \(([^)]*)\)',shell("dumpsys notification --noredact")) if "63796" in x or "Customer" in x or "Company" in x][:3])
def over(): json.dump([],open("/tmp/live.json.tmp","w")); os.replace("/tmp/live.json.tmp","/tmp/live.json"); sh("emu","gsm","cancel","8000000502"); time.sleep(3)
shell("input keyevent 3"); time.sleep(2); ring("3_home"); over()
print("put:",open("/tmp/put.log").read()[-300:]); print("card gone:",len(re.findall(r"Window #\d+ Window\{\w+ u0 "+P+r"\}",shell("dumpsys window windows"))))
shell("input keyevent 223"); time.sleep(4); ring("4_locked"); over()
shell("input keyevent 224"); shell("wm dismiss-keyguard"); time.sleep(1); ring("5_answer",6); sh("emu","gsm","accept","8000000502"); shell("input keyevent 5"); time.sleep(2); shot("6_talking"); over()
shell(f"appops set {P} SYSTEM_ALERT_WINDOW ignore"); shell("input keyevent 3"); ring("7_nopermission"); over(); shell(f"appops set {P} SYSTEM_ALERT_WINDOW allow")
# a personal call must not show anything, and nothing is recorded
sh("emu","gsm","call","9876543210"); time.sleep(6); shot("8_personal"); print("personal windows:",len(re.findall(r"Window #\d+ Window\{\w+ u0 "+P+r"\}",shell("dumpsys window windows")))); sh("emu","gsm","cancel","9876543210"); time.sleep(2)
go(); time.sleep(4); tap("Recent"); time.sleep(2); shot("9_recent"); print("recent:",texts()[4:14])
print("log:",[x[0] for x in db.execute("select message from log order by id desc limit 12")])
print("inbound rows:",db.execute("select customer_number,result,source from calls where direction='inbound'").fetchall())
open(O+"/crash.txt","w").write(sh("logcat","-d","-b","crash").stdout.decode(errors="replace"))
