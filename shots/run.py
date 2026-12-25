import subprocess as S,json,re,time,os,datetime as D
from xml.sax.saxutils import escape
import importlib.util
P="com.kondaas.dialer"; O="/tmp/shots"; os.makedirs(O,exist_ok=True)
def sh(*a): return S.run(["adb",*a],capture_output=True,timeout=90)
def shell(c): return sh("shell",c).stdout.decode(errors="replace")
def shot(n): open(f"{O}/{n}.png","wb").write(sh("exec-out","screencap","-p").stdout); print("shot",n,flush=True)
def tap(t):
    for _ in range(4):
        shell("uiautomator dump /sdcard/u.xml"); x=shell("cat /sdcard/u.xml")
        for m in re.finditer(r'<node [^>]*>',x):
            g=m.group(0)
            if f'text="{t}"' in g or f'content-desc="{t}"' in g:
                a=list(map(int,re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',g).groups())); shell(f"input tap {(a[0]+a[2])//2} {(a[1]+a[3])//2}"); time.sleep(1.2); return True
        time.sleep(1)
    print("NOT FOUND",t,flush=True); return False
src=open("shots/server.py").read().split("class H")[0]; ns={}; exec(src,ns)
now=D.datetime.utcnow()
recent=[{"customer":ns["C"][i]["phone"],"direction":"inbound" if i%3==1 else "outbound","method":"tap","name":ns["C"][i]["name"],"startedAt":(now-D.timedelta(minutes=m)).strftime("%Y-%m-%dT%H:%M:%SZ")} for i,m in enumerate([4,21,48,95,170,260,1500])]
def prefs(theme,signed=True):
    d={"server":"http://10.0.2.2:8080","theme":theme}
    if signed: d.update(token="t",user=json.dumps(ns["U"]),config='{"callbackAvailable":true}',customers=json.dumps(ns["C"]),recent=json.dumps(recent))
    open("/tmp/p.xml","w").write("<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n"+"".join(f'<string name="{k}">{escape(v)}</string>\n' for k,v in d.items())+"</map>\n")
    shell(f"am force-stop {P}"); sh("push","/tmp/p.xml","/data/local/tmp/p.xml"); shell("chmod 644 /data/local/tmp/p.xml")
    shell(f"run-as {P} mkdir -p shared_prefs"); print(shell(f"run-as {P} cp /data/local/tmp/p.xml shared_prefs/dialer.xml"))
def start(): shell(f"monkey -p {P} -c android.intent.category.LAUNCHER 1"); time.sleep(5)
print(sh("install","-r","-g","app/build/outputs/apk/debug/app-debug.apk").stdout.decode())
for c in ["settings put global sysui_demo_allowed 1","am broadcast -a com.android.systemui.demo -e command enter","am broadcast -a com.android.systemui.demo -e command clock -e hhmm 1646","am broadcast -a com.android.systemui.demo -e command notifications -e visible false","am broadcast -a com.android.systemui.demo -e command battery -e level 82 -e plugged false","setprop persist.sys.timezone Asia/Kolkata"]: shell(c)
prefs("midnight",False); start(); shell("input keyevent 111"); time.sleep(5); shot("1_signin")
prefs("midnight"); start(); shot("0_first")
shot("2_dial_empty")
for k in "9000019254": tap(k)
shot("2_dial")
tap("Contacts"); time.sleep(1); shot("3_contacts")
tap("Recent"); time.sleep(1); shot("4_recent")
tap("Recordings"); time.sleep(3); shot("5_recordings")
tap("Contacts"); tap("Ganesh Traders"); time.sleep(.5); shot("6_calling")
time.sleep(6); shot("7_phone_call"); print(shell("dumpsys telecom | grep -iE 'state|handle' | head -20"))
shell("input keyevent KEYCODE_ENDCALL"); time.sleep(3)
for t in ["kondaas","red","dark","christmas"]:
    prefs(t); start(); time.sleep(1); shot("t_"+t)
open(O+"/crash.txt","w").write(sh("logcat","-d","-b","crash").stdout.decode(errors="replace"))
