# Kondaas Dialer — base version (locked 24 Dec 2026, 6:30 PM)

Switch **v3.5** + app **v3.1.1**: tested working end to end on 24 Dec 2026.
Roll back to this any time with **ROLLBACK.bat** in this folder (git branch `base-v3.5`).

## What is proven working

**Outbound (tap-to-call)** — staff SIM 92458 05131, company number 0892587 1393
1. Staff taps a customer or types a number in the app (request over office Wi-Fi).
2. The phone calls the company number as a normal call (straight to the call screen).
3. The switch moves the call to the customer while it is still ringing (about 2 s); customer sees the company number.
4. Recorded by Vonage.

**Inbound** — tested 6:17 PM, customer 63796 53963 → 0892587 1393 → staff SIM, answered, 58 s.
- The switch replaces the company side of the call with the staff SIM (`from` = company number).
- "Incoming calls" cards: one per extension, made by itself when a staff member with that extension is added.

## Files

| File | What |
|---|---|
| `dialer-switch-v3.5.exe` | Office switch |
| `KondaasDialer-v3.1.1.apk` | Android app |
| `switch-settings.env` | Switch settings at lock time |
| `switch-data-snapshot/` | Switch data at lock time (staff, contacts, cards, logs) |
| `KondaasDialer-v3.5-source.zip` | All source code (app + switch) |
| `ROLLBACK.bat` | Puts this version back (asks before settings and data) |

## Settings at lock time

- `SWITCH_ENABLED=true` (incoming switching live, only for cards switched On)
- `ALLOW_INTERNET_CALLBACK=true`, `CALL_MODE=dialin`
- Ext 464 card: On, "Always" (test setting)

## Key facts learned

- Vonage redirect needs `state: "active"`; `from` = the side of the call to replace (the company number), `to` = where it goes.
- Click-to-dial cannot ring a staff SIM first (not an account device); from an extension it rings only that extension's devices.
- Android opens the dialer instead of calling if the app's call permission/app-op is off; the app now checks (Settings → Call test).
- Some phones (OPPO) send app traffic over mobile data while on Wi-Fi; the app binds requests to Wi-Fi.
- Phones on 4G outside the office need a public address for the switch (Cloudflare tunnel) — not done yet.
