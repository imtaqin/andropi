---
name: android-app
description: Turn a web app into a real Android app (APK) the user can install, built in the cloud with GitHub Actions and installed from the chat. Use when the user asks for an Android app, an APK, "make this an app", or to put a page/game/tool on their home screen as an app.
---

# Android apps from AndroPI

Android's build tools (aapt2) have no arm64 Linux build, so Gradle cannot
build an APK on the phone, not even in the Linux container. Build in the
cloud instead: GitHub Actions builds the APK, you download it back and call
`install_apk`, which opens Android's installer. Do not try an on-device
Gradle build.

The app is a fast native shell (Kotlin, one Activity, WebView) around a web
app in `app/src/main/assets/www/`, served from
`https://appassets.androidplatform.net/www/`, so `fetch`, ES modules,
`localStorage` and relative paths all work offline. Build the UI with the
web-app and ui-designer skills, mobile first, and it becomes the app.

## Needs

- The user's GitHub account connected in AndroPI (Settings, Accounts).
  `$GITHUB_TOKEN` is then set in your shell. If it is missing, ask them to
  connect GitHub and stop.
- `git` and `curl` (both built in).

## Steps

1. **Project.** Copy the template next to the web app, e.g.
   `cp -r <this skill's folder>/template ~/workspace/<name>-android`
   (this skill's folder is where this SKILL.md lives, under the agent's
   skills directory). Then set it up:
   - App id: replace `com.example.app` in `app/build.gradle.kts`
     (`namespace` and `applicationId`) and move
     `app/src/main/kotlin/com/example/app/MainActivity.kt` to the matching
     folder with the new `package` line. Use a reverse-domain id such as
     `io.github.<login>.<name>` (lowercase, letters, digits, dots).
   - Name: `app/src/main/res/values/strings.xml`.
   - Colors: `background` (match the page background, avoids a white flash)
     and `icon_background` in `res/values/themes.xml`; set
     `windowLightStatusBar` to false for dark pages.
   - Icon: replace the path in `res/drawable/ic_launcher_foreground.xml`
     with the app's glyph (keep it inside the middle 66x66 of 108). An
     Iconify icon from `asset_search` works: copy its `d=` path and scale it
     with a `<group android:scaleX android:scaleY android:translateX
     android:translateY>` (a 24 px icon: scale 2.75, translate 21).
   - Web app: copy the web app's files into `app/src/main/assets/www/`
     with `index.html` at the top.
   - Version: bump `versionCode` (and `versionName`) in
     `app/build.gradle.kts` for every new build the user installs.

2. **Repository.** Create it and push (private unless the user wants it
   public):
   ```sh
   cd ~/workspace/<name>-android
   curl -s -H "Authorization: Bearer $GITHUB_TOKEN" https://api.github.com/user/repos \
     -d '{"name":"<name>-android","private":true}'
   git init -b main && git add -A && git commit -m "Android app"
   git remote add origin https://github.com/<login>/<name>-android.git
   git push -u origin main
   ```
   (The github skill covers auth if the push asks for credentials.)

3. **Build.** The push starts `.github/workflows/android.yml`. The first run
   also creates the signing key and commits it (so later APKs install as
   updates), then builds and publishes the APK as the `latest` release. It
   takes about 3 to 5 minutes. Watch it:
   ```sh
   curl -s -H "Authorization: Bearer $GITHUB_TOKEN" \
     "https://api.github.com/repos/<login>/<repo>/actions/runs?per_page=1" \
     | grep -E '"(status|conclusion|html_url)"' | head -3
   ```
   Poll every 30 to 60 seconds (`sleep 45`) until `completed`. On failure,
   read the log: `GET /repos/<login>/<repo>/actions/runs/<id>/jobs`, then
   `GET /repos/<login>/<repo>/actions/jobs/<job id>/logs` (follow the
   redirect with `curl -L`), fix, commit, push again. After the first run,
   `git pull` before your next commit (the workflow pushed the key).

4. **Download and install.**
   ```sh
   asset=$(curl -s -H "Authorization: Bearer $GITHUB_TOKEN" \
     https://api.github.com/repos/<login>/<repo>/releases/tags/latest \
     | grep -o '"url": *"[^"]*/releases/assets/[0-9]*"' | head -1 | grep -o 'https[^"]*')
   curl -sL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/octet-stream" \
     "$asset" -o ~/workspace/<name>-android/<name>.apk
   ```
   Then call `install_apk` with that path. Android asks the user to allow
   installs from AndroPI the first time, then shows the install screen;
   tell them to tap Install. Never claim it is installed until they say so.

## Updates

Change the web files (or Kotlin), bump `versionCode`, commit, push, wait for
the run, download, `install_apk` again. Same key, so it updates in place.

## Native features

Need something the web can't do (notifications, files, sensors)? Add a
small `@JavascriptInterface` object to `MainActivity` with
`web.addJavascriptInterface(Bridge(), "Android")` and call
`window.Android.method()` from the page. Add any permission to
`AndroidManifest.xml`. Keep it small; most apps need none.

## Google Play

The APK is signed with a key kept in the repository, which is fine for
sideloading. For Google Play, the user needs their own upload key and an
`.aab` (`gradle bundleRelease`); say so instead of attempting it.
