# cc-whiplash-plugin
DON'T SLOW DOWN! PICK IT UP! FASTER! FASTER! FASTER!

![whiplash](whiplash-milesteller.gif)

A Claude Code plugin that plays a short looping video under the spinner while
Claude is thinking. Silent, at the clip's native 29.97 fps, 5.5 seconds on loop.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install whiplash --marketplace Jaksy-dev/cc-whiplash-plugin
```

Answer `y` to add the marketplace, then pick a scope (user scope = every session).

From a shell:

```
claude plugin install whiplash --marketplace Jaksy-dev/cc-whiplash-plugin
```

## How it looks in your terminal

- **kitty, Ghostty**: real pictures (PNG frames from `media/frames/`), up to
  160 columns wide.
- **iTerm2 3.5+** (with Claude Code's fullscreen rendering), or kitty/Ghostty
  inside tmux with `allow-passthrough` and `focus-events` on: real pictures,
  sent as bytes.
- **Everything else** (Alacritty, Konsole, GNOME Terminal, ...): a character
  video drawn with colored block glyphs from `media/short.rgb`.

The terminal is detected from `TERM`, `TERM_PROGRAM`, `KITTY_WINDOW_ID`,
`GHOSTTY_RESOURCES_DIR` and `TMUX`. If a terminal turns out not to draw the
pictures, the plugin falls back to the character video by itself.

The video fits the terminal: as wide as the window allows (up to the limits
above) and at most about 60% of its height. A bigger window or a smaller font
gives more detail.

## Settings

In `/config`, **Fallback style** (only for terminals without images):

- `quadrant` (default): 2x2 pixels per character, sharper, fewer colors
- `half`: 1x2 pixels per character, smoother colors

## Changing the clip

The frames are pre-decoded with ffmpeg. To use another clip, re-run these and
update `FPS`, `FRAME_COUNT` and the size constants in `hooks/register.tsx` if they
change:

```sh
ffmpeg -i clip.mp4 -an -vf "crop=1920:800:0:140,scale=960:402:flags=lanczos" -fps_mode passthrough media/frames/%03d.png
ffmpeg -i clip.mp4 -an -vf "crop=1920:800:0:140,scale=256:108:flags=area" -fps_mode passthrough -pix_fmt rgb24 -f rawvideo media/short.rgb
```
