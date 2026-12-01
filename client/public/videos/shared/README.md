# Start and lobby background video

Place the desktop background video here with this exact path:

`public/videos/shared/start-lobby-bg-desktop.mp4`

Recommended export settings:

- MP4 container with H.264 video
- No audio track
- Same aspect ratio as `start-lobby-bg-desktop.png`
- `1920x1080` or smaller
- Web-optimized / fast-start enabled
- Keep the file as small as practical for first-page loading

The existing desktop PNG remains the loading, playback-failure, and
reduced-motion fallback. Mobile screens continue to use the existing mobile PNG.
