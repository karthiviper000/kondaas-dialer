import os, subprocess, sys, time, requests, json
from pywinauto import Application, Desktop
from PIL import ImageGrab
R=sys.argv[1]; A='http://127.0.0.1:18085'; V='http://127.0.0.1:19095'; n=0; bad=0
def shot(name):
    global n; n+=1; time.sleep(.5); ImageGrab.grab().save(f'{R}/out/{n:02d}-{name}.png')
def check(what, ok):
    global bad; print('ok  ' if ok else 'FAIL', what, flush=True); bad+=not ok
def until(f, s=12):
    t=time.time()
    while time.time()-t<s:
        try:
            r=f()
            if r: return r
        except Exception: pass
        time.sleep(.2)
    return None
def api(t,m,p,b=None): r=requests.request(m,A+p,json=b,headers={'authorization':'Bearer '+t} if t else {}); return r.json()
T=api('','POST','/api/login',{'username':'admin','password':'test12345'})['token']; api(T,'POST','/api/rollout/sync')
print(api(T,'POST','/api/staff',{'name':'Yazhini','username':'yazhini','password':'pass-12345-desk','role':'staff','extension':'464','mobile':'9245805131','vonage_number':'918925871010'}))
live=lambda *c: requests.post(V+'/live',json=list(c)); moves=lambda: requests.get(V+'/moves').json()
call=lambda i,f,s='ringing': {'call_id':i,'direction':'INBOUND','status':s,'from_number':f,'to_number':'918925871010','extension':'464','start_time':str(int(time.time()*1e6))}
env=dict(os.environ,KONDAAS_DESK_SWITCH=A,KONDAAS_DESK_DATA=os.path.abspath('data')); exe=f'{R}/pub/KondaasDesk.exe'
p=subprocess.Popen([exe],env=env); d=Desktop(backend='uia')
W=lambda: d.window(title='Kondaas Desk'); C=lambda: d.window(title='Incoming call')
check('the app opens', until(lambda: W().exists(),40)); time.sleep(1); shot('login')
def el(w,i): return w().child_window(auto_id=i)
def text(w,i): return until(lambda: el(w,i).wrapper_object().window_text(),6)
def click(w,i): el(w,i).wrapper_object().invoke()
el(W,'user').wrapper_object().set_edit_text('yazhini'); el(W,'pass').wrapper_object().set_edit_text('wrong-one'); click(W,'login'); time.sleep(2); shot('wrong-password')
el(W,'pass').wrapper_object().set_edit_text('pass-12345-desk'); click(W,'login')
check('signed in and ready', until(lambda: text(W,'status')=='Ready for calls')); check('says how to answer: '+str(text(W,'how')), 'Vonage' in (text(W,'how') or '')); shot('ready')
# 1. before Airtel's details: the real number on the PC
live(call('C1','916379653963')); check('pop-up with the real number', until(lambda: '63796 53963' in text(C,'who')+text(C,'number'))); shot('ring-no-headset')
click(C,'answer'); time.sleep(1); print('note:', text(C,'note')); shot('vonage-not-open')
click(C,'colleague'); time.sleep(.5); el(C,'search').wrapper_object().set_edit_text('reeg'); time.sleep(.4); shot('colleagues'); click(C,'send')
check('sent to extension 415', until(lambda: [m for m in moves() if m['id']=='C1' and '415' in json.dumps(m['to'])])); check('pop-up closes', until(lambda: not C().exists()))
live(call('C2','919876543210')); until(lambda: C().exists()); click(C,'mobile'); check('sent to my mobile', until(lambda: [m for m in moves() if m['id']=='C2' and '9245805131' in json.dumps(m['to'])])); until(lambda: not C().exists())
live(call('C3','919811112222')); until(lambda: C().exists()); click(C,'decline'); time.sleep(.5); live(); check('caller gives up: closes', until(lambda: not C().exists())); shot('recents')
live(call('C4','919811113333')); until(lambda: C().exists()); live(call('C4','919811113333','on-call')); check('answered elsewhere is said', until(lambda: 'another phone' in text(C,'state'))); shot('elsewhere'); live(); until(lambda: not C().exists())
# 2. with SIP details: the headset line
print(api(T,'PUT','/api/desk',{'server':'127.0.0.1','port':15090,'transport':'udp','lines':'464, 464, x'}))
check('headset line connects by itself', until(lambda: 'headset' in text(W,'how') and 'Answer here' in text(W,'how'),80)); shot('headset-ready')
open('ring.txt','w').write('916379653963'); live(call('S1','916379653963')); check('rings with Answer', until(lambda: el(C,'answer').wrapper_object().window_text()=='Answer')); time.sleep(.7); shot('ring-headset')
click(C,'answer'); check('answered on the line', until(lambda: os.path.exists('answered.txt') and open('answered.txt').read()=='True')); live(call('S1','916379653963','on-call')); time.sleep(2.5); check('talking', text(C,'state')=='Talking'); print('clock', text(C,'clock'),'note',text(C,'note')); shot('talking')
click(C,'mute'); time.sleep(.4); check('muted', 'muted' in text(C,'state')); click(C,'mute'); click(C,'hold'); time.sleep(.8); check('on hold', text(C,'state')=='On hold'); shot('hold'); click(C,'hold'); time.sleep(.6)
click(C,'hangup'); check('hang up closes it', until(lambda: not C().exists())); check('the caller side ended', until(lambda: os.path.exists('over.txt'))); print('caller got samples:', open('over.txt').read()); live(); time.sleep(1)
click(W,'settings'); time.sleep(.6); shot('settings'); click(W,'test'); time.sleep(.6); print('test note:', text(W,'testnote')); click(W,'settings'); shot('recents-end')
p2=subprocess.Popen([exe],env=env); check('second start hands over to the first', until(lambda: p2.poll() is not None,20)); check('still running', p.poll() is None)
e='data/errors.txt'; check('no errors written', not os.path.exists(e)); print(open(e).read()[:4000] if os.path.exists(e) else '')
p.kill(); print('ALL APP CHECKS PASSED' if not bad else f'{bad} FAILED')
