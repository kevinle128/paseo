# Video fixtures

Real media files for the video preview tests. Made once with `ffmpeg version 9.0.2` (Homebrew).

| File        | Size in bytes | Command                                                                                                            |
| ----------- | ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `clip.webm` | 4218          | `ffmpeg -f lavfi -i testsrc=size=64x48:rate=10 -t 1 -c:v libvpx -b:v 50k -an clip.webm`                            |
| `clip.avi`  | 9816          | `ffmpeg -f lavfi -i testsrc=size=64x48:rate=10 -t 1 -c:v mpeg4 -an clip.avi`                                       |
| `clip.mp4`  | 17280         | `ffmpeg -f lavfi -i testsrc=size=320x240:rate=25 -t 3 -c:v libx264 -pix_fmt yuv420p -movflags +faststart clip.mp4` |

- `clip.webm` plays in Chromium. `clip.avi` is a file that Chromium cannot play.
- `clip.mp4` is H.264. Use it in Electron, iOS and Android only: Playwright Chromium may lack the
  proprietary codecs.
