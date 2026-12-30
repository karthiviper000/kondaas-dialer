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
A=post("/api/people/add",{"text":"Ravi Kumar\nMeena S\nSuresh","team":"Stores"},adm)["added"]; ravi,meena=A[0],A[1]
db.execute("update staff set extension='501',vonage_number='+918000000501' where username='suresh'"); db.commit()
mt=post("/api/login",{**meena,"kind":"app"})["token"]
def get(p,t): return json.load(U.urlopen(U.Request("http://localhost:8080"+p,headers={"authorization":"Bearer "+t})))
news=get("/api/app/chat",adm)["chats"][0]["id"]; post(f"/api/app/chat/{news}",{"text":"Office closes at 1 PM on 31 December. Happy New Year!"},adm)
print(sh("install","-r","-g","app/build/outputs/apk/debug/app-debug.apk").stdout.decode())
go=lambda: shell(f"monkey -p {P} -c android.intent.category.LAUNCHER 1")
go(); time.sleep(12)
if "Username" not in texts(): shell("input keyevent 4"); go(); time.sleep(5)
fill("username",ravi["username"]); fill("password",ravi["password"]); shell("input keyevent 111"); tap("signIn","id"); time.sleep(7); shot("1_wait"); print("waiting:",texts())
shell("input tap 540 1650"); time.sleep(.25); shot("2_tap"); print("tapped:",[x for x in texts() if "number" in x.lower()])
tap("Open chat"); time.sleep(3); shot("3_chats"); print("chats:",texts())
tap("Meena S"); time.sleep(3); print("empty chat:",texts())
def field(h,v):
    for g in re.findall(r'<node [^>]*>',dump()):
        if 'android.widget.EditText' in g and h in g:
            a=list(map(int,re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',g).groups())); shell(f"input tap {(a[0]+a[2])//2} {(a[1]+a[3])//2}"); time.sleep(.6); shell(f"input text '{v}'"); return True
def desc(d):
    for g in re.findall(r'<node [^>]*>',dump()):
        if f'content-desc="{d}"' in g:
            a=list(map(int,re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',g).groups())); shell(f"input tap {(a[0]+a[2])//2} {(a[1]+a[3])//2}"); time.sleep(1.5); return True
    print("NO DESC",d); return False
print("field",field("Message","Is%sthe%sinverter%spacked?"),desc("Send"))
c=[x for x in get("/api/app/chat",mt)["chats"] if x["kind"]=="dm"][0]["id"]; print("server got:",[m["text"] for m in get(f"/api/app/chat/{c}",mt)["messages"]])
post(f"/api/app/chat/{c}",{"text":"Yes, leaving at 4. Bring tea \u2615"},mt); time.sleep(4); print("live reply:",texts()); shot("4_chat")
shell("input keyevent 4"); shell("input keyevent 4") if "Message" in texts() else None; time.sleep(2); shell("input keyevent 3"); time.sleep(2)
post(f"/api/app/chat/{c}",{"text":"Tea is getting cold"},mt); print(shell(f"cmd jobscheduler run -f {P} 7")); time.sleep(6); print("notice:",re.findall(r'android.(?:title|text)=\S+ \(([^)]*)\)',shell("dumpsys notification --noredact"))[:8])
shell("cmd statusbar expand-notifications"); time.sleep(2); shot("5_notice"); tap("Tea is getting cold"); time.sleep(4); print("opened from notice:",texts()); shot("6_unread")
tap("My number"); time.sleep(1)
sid=[x["id"] for x in get("/api/staff",adm) if x["username"]==ravi["username"]][0]; db.execute("insert or ignore into rollout(extension,name,number) values('502','RAVI','+918000000502')"); db.commit()
r=U.Request(f"http://localhost:8080/api/staff/{sid}",json.dumps({"extension":"502","vonage_number":"+918000000502"}).encode(),{"content-type":"application/json","authorization":"Bearer "+adm},method="PUT"); U.urlopen(r)
for _ in range(20):
    time.sleep(4)
    if "Contacts" in texts(): break
print("number arrived after",_*4,"s:",texts()[:14]); shot("7_arrived")
field("mobile number","9000011111"); tap("Save"); time.sleep(2)
shell(f"am force-stop {P}"); x=shell(f"run-as {P} cat shared_prefs/dialer.xml"); open("/tmp/p.xml","w").write(x.replace("</map>",'<string name="theme">christmas</string></map>')); sh("push","/tmp/p.xml","/data/local/tmp/p.xml"); shell(f"run-as {P} cp /data/local/tmp/p.xml shared_prefs/dialer.xml"); go(); time.sleep(7); shot("8_winter"); print("winter:",texts()[:8])
tap("Chat"); time.sleep(3); shot("9_winterchat"); print("colleague call:",desc("Call Suresh")); time.sleep(1.5); shot("a_call"); print(texts()[:12]); shell("input keyevent 6"); time.sleep(1)
print("log:",sqlite3.connect("/tmp/sw/data/switch.db").execute("select message from log order by id desc limit 6").fetchall())
print("frames:",shell(f"dumpsys gfxinfo {P}").split("Total frames")[-1][:260])
open(O+"/crash.txt","w").write(sh("logcat","-d","-b","crash").stdout.decode(errors="replace"))
