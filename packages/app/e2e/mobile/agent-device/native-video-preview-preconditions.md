# Native video preview regression

Copy `clip.mp4` and `clip.avi` from `../fixtures/video/` into a workspace on a test daemon. In
the Android or iOS app, connect to that daemon, open the workspace's Files tab, and tap
`clip.mp4`. The native player should show colour bars with its own controls.

With that preview open, run:

```sh
agent-device test packages/app/e2e/mobile/agent-device/native-video-preview.ios.ad \
  --metro-port <port> --artifacts-dir .artifacts/video-preview
```

The Android counterpart is `native-video-preview.android.ad`. The scripts reopen the installed
app with its current preview and wait for the video element. They do not press Play.

Then check by hand and record each result with a screenshot in the pull request:

- (a) iOS and Android: the picture shows, and the native controls play and seek.
- (b) iOS and Android: play (not fullscreen), send the app to the background, return. Playback
  is paused and stays paused. On iOS the app passes through `inactive`; on Android it goes
  straight to `background`.
- (c) Android: enter fullscreen and play. Playback continues, because a `background` report
  does not pause fullscreen playback.
- (d) iOS: enter fullscreen and play, send the app to the background, return. Playback is
  paused, because `inactive` pauses even in fullscreen. Not run on Android.
- (e) iOS and Android: open the MP4 again, press Play while the loading overlay still shows,
  at once send the app to the background, return. Playback is paused. If the 3 s clip loads too
  fast, use a larger MP4 (`-t 60` in the `clip.mp4` command of `../fixtures/video/README.md`)
  and do not commit that file.
- (f) iOS and Android: switch to another file tab while it plays, come back. Playback is paused.
- (g) iOS: open `clip.avi`. The panel shows "This video can't be played on this device" with
  Try again and Download, and Download saves the file.

Web checks, recorded in the pull request:

- (h) Electron: play, minimise the window, restore. Playback is paused. Switching focus does not
  set `document.hidden`; minimising does.
- (i) Safari: play, switch to another browser tab, return. Playback is paused.

Use English app language.
