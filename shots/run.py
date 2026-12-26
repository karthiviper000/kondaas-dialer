import subprocess as S,json,re,time,os,sqlite3,urllib.request as U
P="com.kondaas.dialer"; O="/tmp/shots"; os.makedirs(O,exist_ok=True)
def sh(*a): return S.run(["adb",*a],capture_output=True,timeout=90)
def shell(c): return sh("shell",c).stdout.decode(errors="replace")
def shot(n): open(f"{O}/{n}.png","wb").write(sh("exec-out","screencap","-p").stdout); print("shot",n,flush=True)
def dump(): shell("uiautomator dump /sdcard/u.xml"); return shell("cat /sdcard/u.xml")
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
code=post("/api/app-code",{"extension":"501"},adm)["code"]; print("code",code)
print(sh("install","-r","-g","app/build/outputs/apk/debug/app-debug.apk").stdout.decode())
shell(f"run-as {P} mkdir -p shared_prefs"); open("/tmp/p.xml","w").write("<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map><string name=\"server\">http://10.0.2.2:8080</string></map>\n"); sh("push","/tmp/p.xml","/data/local/tmp/p.xml"); shell("chmod 644 /data/local/tmp/p.xml"); shell(f"run-as {P} cp /data/local/tmp/p.xml shared_prefs/dialer.xml")
shell(f"monkey -p {P} -c android.intent.category.LAUNCHER 1"); time.sleep(12); shot("1_register")
fill("username","90000"); fill("password",code); shell("input keyevent 111"); tap("signIn","id"); print("short number:",texts())
fill("username","9000011111"); fill("password","501-000000" if not code.endswith("000000") else "501-111111"); shell("input keyevent 111"); tap("signIn","id"); shot("2_confirm"); tap("Yes, register"); time.sleep(3); print("wrong code:",texts()); shot("3_wrong")
fill("password",code); shell("input keyevent 111"); tap("signIn","id"); tap("Yes, register"); time.sleep(3); print("right code:",texts()); shot("4_done"); tap("Continue"); time.sleep(4); shot("5_home"); print("home:",texts()[:12])
print("db:",sqlite3.connect("/tmp/sw/data/switch.db").execute("select name,substr(mobile,1,14),mobile_from,vonage_number from staff where extension='501'").fetchall())
print("reads back:",[r["staff"]["mobile"] for r in json.load(U.urlopen(U.Request("http://localhost:8080/api/rollout",headers={"authorization":"Bearer "+adm})))["rows"]])
shell(f"am force-stop {P}"); shell(f"monkey -p {P} -c android.intent.category.LAUNCHER 1"); time.sleep(5); print("after restart:",texts()[:6])
shell(f"run-as {P} rm shared_prefs/dialer.xml"); shell(f"am force-stop {P}"); shell(f"run-as {P} cp /data/local/tmp/p.xml shared_prefs/dialer.xml"); shell(f"monkey -p {P} -c android.intent.category.LAUNCHER 1"); time.sleep(10); tap("other","id"); shot("6_username"); print("username mode:",texts())
open(O+"/crash.txt","w").write(sh("logcat","-d","-b","crash").stdout.decode(errors="replace"))
