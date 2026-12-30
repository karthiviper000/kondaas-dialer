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
rid=[x["id"] for x in get("/api/app/people",mt)["people"] if x["name"]=="Ravi Kumar"][0]
c=pt("/api/app/chat/open",{"staff_id":rid},mt)["id"]
g=pt("/api/app/groups",{"name":"Tea club","ids":[rid]},mt)["id"]
pt("/api/app/stories",{"text":"200 kW done this week. Thank you, team! 🎉","bg":2},mt); pt("/api/app/about",{"text":"🔧 On site till 4"},mt)
m=raw("/api/app/media?name=site.png&mime=image/png&w=1200&h=900",png,mt)["id"]; pid=pt(f"/api/app/chat/{c}",{"text":"Panels are up!","media":m},mt)["id"]
tap("Open chat"); time.sleep(3); print("battery:",texts()[:3]); shot("1_battery"); tap("Continue"); time.sleep(2); print("system:",texts()[:4]); tap("Allow"); time.sleep(2); shot("2_list"); print("list:",texts())
print("service:",("ChatService" in shell("dumpsys activity services "+P)),"exempt:",P in shell("dumpsys deviceidle whitelist"))
tap("Join"); time.sleep(3); print("group:",texts()); field("Message","Two%steas%splease"); desc("Send"); time.sleep(2); shell("input keyevent 4"); time.sleep(1); shell("input keyevent 4") if "Two teas please" in texts() else None; time.sleep(1)
tap("Meena S"); time.sleep(4); shot("3_photo"); print("photo chat:",texts()); print("photo gone from switch:",db.execute("select gone from media where id=?",(m,)).fetchall(), os.listdir("/tmp/sw/data/chat-media"))
desc("Emojis"); time.sleep(1); shot("4_emoji"); tap("🎉") if "🎉" in texts() else tap("😀"); shell("input keyevent 4"); time.sleep(1); desc("Send"); time.sleep(1.5)
hold("Panels are up!"); shot("5_menu"); print("menu:",texts()); desc("❤️") ; time.sleep(1.5); hold("Panels are up!"); tap("Reply"); time.sleep(1); field("Message","Looks%sgreat"); desc("Send"); time.sleep(2)
get("/api/app/chat/wait",mt); time.sleep(1.5); print("ticks delivered:",[x for x in texts() if "✓" in x]); get(f"/api/app/chat/{c}",mt); time.sleep(1.5); print("ticks read:",re.findall(r'content-desc="([^"]*(?:read|delivered|sent))"',dump())); shell("input keyevent 111"); time.sleep(1); shot("6_chat")
print("server sees:",[(x["text"],x["reply"] and x["reply"]["text"],x["reactions"]) for x in get(f"/api/app/chat/{c}",mt)["messages"]])
desc("Record a voice message"); time.sleep(4); shot("7_voice"); print("voice:",texts()[-4:]); desc("Send voice message"); time.sleep(3)
sh("push","/tmp/site.png","/sdcard/Download/site.png"); shell("am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Download/site.png"); time.sleep(2)
desc("Send a photo"); shot("8_attach"); print("attach:",texts()); tap("🖼️   Photo or video from this phone"); time.sleep(4); print("picker:",texts()[:8]); shot("8b_picker"); desc("Photo taken"); time.sleep(6)
print("media sent:",[(x["media"] or {}).get("kind") and (x["media"]["kind"],x["media"]["w"],x["media"]["secs"],len(x["media"]["thumb"] or "")) for x in get(f"/api/app/chat/{c}",mt)["messages"]]); shot("9_media")
desc("Send a photo"); tap("📷   Take a photo"); time.sleep(6); shot("9b_camera"); print("camera app:",shell("dumpsys activity activities | grep -m1 topResumedActivity")); 
for _ in range(3): shell("input keyevent 4"); time.sleep(1.2)
go(); time.sleep(3); tap("Chat"); time.sleep(2); desc("Story: Meena"); time.sleep(2); shot("a_story"); print("story:",texts()); desc("Close"); time.sleep(1)
desc("Story: Add story"); time.sleep(1.5); field("Write something","Happy%sNew%sYear%s2027"); shell("input keyevent 111"); time.sleep(1); shot("b_newstory"); tap("Share"); time.sleep(3); print("stories:",[(x["name"],x["items"][0].get("viewers")) for x in get("/api/app/stories",mt)["stories"]])
shell("input keyevent 3"); time.sleep(3); t0=time.time(); pt(f"/api/app/chat/{c}",{"text":"Where are you?"},mt)
while time.time()-t0<20 and "Where are you?" not in shell("dumpsys notification --noredact"): time.sleep(.5)
print("closed app, notified after %.1fs"%(time.time()-t0)); shell(f"am kill {P}"); shell("input keyevent 223"); time.sleep(5); t0=time.time(); pt(f"/api/app/chat/{c}",{"text":"Hello, screen off"},mt)
while time.time()-t0<30 and "Hello, screen off" not in shell("dumpsys notification --noredact"): time.sleep(.5)
print("screen off, notified after %.1fs"%(time.time()-t0)); shell("input keyevent 224"); shell("wm dismiss-keyguard"); time.sleep(1); shell("cmd statusbar expand-notifications"); time.sleep(2); shot("c_notice"); print("notice:",[x for x in texts() if x][:14]); tap("Reply"); time.sleep(1.5); shell("input text 'On%smy%sway'"); time.sleep(1); shell("input keyevent 66"); time.sleep(4); print("replied:",[x["text"] for x in get(f"/api/app/chat/{c}",mt)["messages"]][-2:]); shot("d_reply")
go(); time.sleep(3)
db.execute("update staff set extension='502',vonage_number='+918000000502',mobile='+919000011111' where username='ravi'"); db.commit(); shell(f"am force-stop {P}"); go(); time.sleep(5); go(); time.sleep(4)
for size in ("Extra large","Small"):
    for g_ in re.findall(r'<node [^>]*>',dump()):
        if 'android.widget.ImageView' in g_ and 'clickable="true"' in g_: x,y=at(g_); break
    shell(f"input tap {x} {y}"); time.sleep(1.5); tap("Text and button size"); tap(size); time.sleep(3); tap("Dial"); time.sleep(1); shot("e_"+size[0]+"_dial"); tap("Chat"); time.sleep(2.5); shot("e_"+size[0]+"_chat"); print(size,texts()[:4])
open(O+"/crash.txt","w").write(sh("logcat","-d","-b","crash").stdout.decode(errors="replace"))
