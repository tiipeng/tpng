# The iPhone app

A native SwiftUI app that puts a company's HQ on the phone. The founder pastes the sign-in link the company's bot
sends on `/hq` (or the bare address of a HQ in Tailscale); the app keeps only the address, signs in once with
the link and stays signed in with HQ's own cookie (90 days). HQ's pages are already made for the
phone, so the app shows them full screen and adds what a browser tab cannot:

- a connect screen, and back to it when the sign-in has ended (401) or the link is refused (403);
- a screen when the Mac cannot be reached, with "Try again";
- pull to refresh, other sites in Safari, HQ's `alert` and `confirm` as native dialogs;
- `tpng://connect?link=…` and `tpng://disconnect` (HQ shows "Connect another company" inside the app).

The app names itself in the user agent (`tpng-ios/<version>`), so HQ knows it runs inside it.
Notifications come through Telegram; HQ's web push does not work inside an app.

## Build

```bash
xcodebuild -project apps/ios/tpng.xcodeproj -scheme tpng -destination 'platform=iOS Simulator,name=iPhone 17' test
```

To try it against the invented example company: `tpng demo`, then paste the printed link into the app in the
simulator (the simulator reaches the Mac at 127.0.0.1).

For a real phone or the App Store, put your signing team and bundle id into `apps/ios/Config/Local.xcconfig`
(not checked in):

```
DEVELOPMENT_TEAM = ABCDE12345
APP_BUNDLE_ID = com.example.tpng
```
