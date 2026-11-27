# cc-whiplash-plugin

DON'T SLOW DOWN! PICK IT UP! FASTER! FASTER! FASTER!!!

![whiplash](whiplash-milesteller.gif)

A Claude Code plugin that plays this looping clip under the spinner while
Claude is thinking.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install whiplash --marketplace Jaksy-dev/cc-whiplash-plugin
```

From a shell:

```
claude plugin install whiplash --marketplace Jaksy-dev/cc-whiplash-plugin
```

If you are using a modern terminal like `kitty` or `ghostty`, the real video should be playing.
If not, it will get interpolated into text characters (blocks).

The terminal is detected from `TERM`, `TERM_PROGRAM`, `KITTY_WINDOW_ID`,
`GHOSTTY_RESOURCES_DIR` and `TMUX`. If a terminal turns out not to draw the
pictures, the plugin falls back to the character video by itself.

The video is fetched from github releases.

## Settings

In `/config`, **Fallback style** (only for terminals without images):

- `quadrant` (default): 2x2 pixels per character, sharper, fewer colors
- `half`: 1x2 pixels per character, smoother colors
