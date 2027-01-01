set -x; R=$(pwd -W 2>/dev/null || pwd); mkdir -p out run && cd run
cat > .env <<'X'
SWITCH_PORT=18085
ADMIN_USERNAME=admin
ADMIN_PASSWORD=test12345
SWITCH_ENABLED=true
SWITCH_POLL_MS=500
VONAGE_API_BASE=http://127.0.0.1:19095
VONAGE_TOKEN_URL=http://127.0.0.1:19095/token
VONAGE_CLIENT_ID=x
VONAGE_CLIENT_SECRET=y
VONAGE_USERNAME=u
VONAGE_PASSWORD=p
VONAGE_ACCOUNT_ID=450523
RECORDING_SYNC_MINUTES=999
X
bun $R/desk/ci/mock.ts > mock.txt 2>&1 & M=$!
bun $R/switch/src/main.ts > switch.txt 2>&1 & S=$!
dotnet $R/desk/Test/bin/Release/net10.0/Test.dll serve > sip.txt 2>&1 & P=$!
pip install -q pywinauto pillow requests 2>&1 | tail -1
sleep 4; python $R/desk/ci/shots.py "$R"; echo "result $?"
kill $M $S $P; for f in switch sip mock; do echo "== $f"; tail -n 6 $f.txt; done
