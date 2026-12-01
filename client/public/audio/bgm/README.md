# Background music assets

Add the licensed final tracks with these exact names:

- `menu.mp3` — start and lobby screens, loops
- `battle.mp3` — battle screen, loops
- The result screen reuses `menu.mp3` on a separate audio element and plays it once.
  A missing `result.mp3` is not requested. Add a dedicated result track only when
  its asset and `BGM_ASSET_PATHS.result` are updated together.

Each file must be MP3, 64–160 kbps, and no larger than 4 MB. The existing menu
and battle masters are 64 and 80 kbps respectively; they remain unchanged.
Use a higher-quality source for future replacements instead of upsampling the
existing compressed tracks. Playback uses the app's fixed 50% BGM volume.
