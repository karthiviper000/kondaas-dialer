# Kondaas Dialer – Android app

## Build the APK (once, about 10 minutes the first time)

1. Install **Android Studio** (free) from developer.android.com/studio.
2. **File → Open** → choose `C:\Users\Lenovo\Dialer\android`. Let it finish "Gradle sync" (it downloads the build
   tools the first time).
3. **Build → Build App Bundle(s) / APK(s) → Build APK(s)**. When it finishes, click **locate**: the file is
   `app\build\outputs\apk\debug\app-debug.apk`.
4. For a version to hand out to all staff, use **Build → Generate Signed App Bundle / APK → APK** and keep the
   key file safe: every later update must be signed with the same key.

This project has not been compiled yet (the tools it needs couldn't be downloaded where it was written).
If Android Studio reports an error, send it over and it will be fixed.

## Install on a staff phone

Copy the APK to the phone (USB, Drive, WhatsApp to self), open it and allow "install unknown apps" for that
source. The app is not on the Play Store; that's intended (it uses call and SMS permissions that Play restricts).

## First start

1. Connect the phone to the office Wi-Fi.
2. Open **Kondaas Dialer**, enter the switch address shown in the switch window (e.g. `http://192.168.1.20:8080`),
   and the username and password from the dashboard.
3. Allow **Phone**, **Call logs**, **SMS** and **Notifications** when asked.

## Using it

- Type a customer's name or number, tap **Call**. The line under the name says how calls will go:
  - *Calls go through the office line* – dial-through, works with no internet, goes straight to the call screen.
  - *Online: the switch will ring your phone* – callback, answer your phone to be connected.
  - *No internet: the app will text the switch* – SMS, then the switch rings you back.
- The customer always sees the company Vonage number. Vonage records the call.
- Status (Available / Busy / On leave / Offline) at the top decides whether the switch sends you calls.
- When a company call rings (a known customer), a notification shows who it is. Personal calls are ignored and
  never logged.
- Calls made with no internet are stored on the phone and sent to the switch next time it's reachable.
