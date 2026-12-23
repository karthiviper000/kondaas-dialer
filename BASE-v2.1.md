# Kondaas Dialer — base version 2.1 (locked 23 Dec 2026)

This is the working base. Later changes start from here; go back to it with the git tag `v2.1-base`.

## What works (tested 23 Dec 2026, 6:47 PM, staff SIM 92458 05131, company number 0892587 1393)

Tap-to-call from the Android app, with no Vonage app on the staff phone:

1. Staff taps a customer (or types a number) and presses Call in the app.
2. The app sends the customer number to the office switch over Wi-Fi or mobile data (a few bytes).
3. The app then dials the staff member's company number (Vonage number) as a normal phone call.
4. The switch sees the staff SIM calling in, matches it to the request, and moves the call to the
   customer with the company number as caller ID (Vonage accepted `state: active` + `from` + `to`).
5. The call is recorded by Vonage under the company recording rule.

## Parts

| Part | File | Notes |
|---|---|---|
| Android app | `KondaasDialer-v2.1.apk` (built from `app/`, versionCode 3) | Sign in with the switch address, staff username and password. |
| Office switch | `dialer-switch.exe` (built from `switch/`, Bun, Windows x64) | Reads `.env` next to it; data in `switch-data/`. |

## Switch settings that matter (`.env`)

- `ALLOW_INTERNET_CALLBACK=true` — tap-to-call on.
- `CALL_MODE=dialin` (default) — the method above. `callback` does not reach staff SIMs (Vonage only rings account devices first).
- `DIALIN_WAIT_SECONDS=60` — how long a tap waits for the staff phone's call.
- Staff record in the dashboard needs: mobile (staff SIM) and Vonage number (the number the app dials and the customer sees).
- `SWITCH_ENABLED=false` — customers calling in are only watched, not moved (not yet tested).

## Known limits at this version

- When the switch first saw the test call it was already answered (Yazhini's desktop or Simultaneous Ring);
  moving it before anyone answers is not yet confirmed.
- Extension 464 has Simultaneous Ring to 92458 05131 turned on from the callback test; it is not needed by v2.1.
- The phone needs Wi-Fi or mobile data only for the request; the call itself is a normal phone call.
- Over mobile data the switch needs a public address (tunnel or static IP); the test used office Wi-Fi.
- Customer calls to the company number being moved to staff SIMs: built, not yet tested.

## Proven along the way

- Vonage Business APIs cannot read keypad tones (dial-through by tones is not possible on this account).
- Click-to-dial with a staff SIM as first leg is refused ("Doesn't belong to account"); from an extension it rings only that extension's own devices, ignoring Simultaneous Ring.
- Redirect needs `state: active` in the body; a bare `{to}` is refused.
