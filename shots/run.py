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
L=post("/api/app-login",{"extension":"501"},adm); print("login made:",L["username"],L["has_mobile"])
print(sh("install","-r","-g","app/build/outputs/apk/debug/app-debug.apk").stdout.decode())
go=lambda: shell(f"monkey -p {P} -c android.intent.category.LAUNCHER 1")
go(); time.sleep(12); shot("1_login"); print("login screen:",texts())
fill("username",L["username"]); fill("password","wrongpass"); shell("input keyevent 111"); tap("signIn","id"); time.sleep(2); print("wrong:",texts()); shot("2_wrong")
fill("password",L["password"]); shell("input keyevent 111"); tap("signIn","id"); time.sleep(6); print("signed in:",texts()); shot("3_mobile")
shell("input tap 540 1200"); 
def edit():
    for g in re.findall(r'<node [^>]*>',dump()):
        if 'android.widget.EditText' in g and 'mobile number' in g: 
            a=list(map(int,re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',g).groups())); shell(f"input tap {(a[0]+a[2])//2} {(a[1]+a[3])//2}"); return True
print("field:",edit()); shell("input text 12345"); tap("Save"); print("short:",texts()); shell("input keyevent "+" ".join(["67"]*12)); shell("input text 9000011111"); shot("4_typed"); tap("Save"); time.sleep(3); shot("5_home"); print("home:",texts()[:14])
print("db:",sqlite3.connect("/tmp/sw/data/switch.db").execute("select name,substr(mobile,1,14),mobile_from from staff where extension='501'").fetchall())
shell(f"am force-stop {P}"); go(); time.sleep(6); print("after restart:",texts()[:8])
S.run(["pkill","-f","switch/src/main.ts"]); shell(f"pm clear {P}"); go(); time.sleep(6); fill("username","a"); fill("password","b"); shell("input keyevent 111"); tap("signIn","id"); time.sleep(4); print("switch down:",texts()); shot("6_down")
open(O+"/crash.txt","w").write(sh("logcat","-d","-b","crash").stdout.decode(errors="replace"))
