# pi-screenshots

Telescope-like screenshot picker for pi coding agent.

## Features

- Centered popup picker
- Newest-first screenshot list
- Multi-select with `space`
- Confirm with `enter`
- Simple single-pane list UI
- Stages selected screenshots, then attaches them to next prompt you send

## Install

```bash
pi install /absolute/path/to/pi-screenshots
```

## Config

Put config in `~/.pi/agent/settings.json`:

```json
{
  "pi-screenshots": {
    "folders": [
      "~/Desktop",
      "~/Documents/Screenshots"
    ]
  }
}
```

Optional keys:

```json
{
  "pi-screenshots": {
    "folders": [
      "~/Desktop",
      "~/Documents/Screenshots"
    ],
    "maxItems": 200,
    "extensions": [".png", ".jpg", ".jpeg", ".webp"]
  }
}
```

`folders` can be string or array of strings.

If `folders` missing, extension uses platform defaults:

- macOS: `~/Desktop`, `~/Documents/Screenshots`
- Windows: `~/Pictures/Screenshots`, `~/OneDrive/Pictures/Screenshots`, `~/Desktop`
- Linux: `~/Pictures/Screenshots`, `~/Pictures`, `~/Desktop`

## Commands

- `/ss`
- `/screenshots`
- `/ss-clear`

## Shortcut

- `Ctrl+Alt+S` open picker

## Preview key

- `p` opens system image preview for current item
  - macOS: Quick Look via `qlmanage`
  - Windows: default app via `Start-Process`
  - Linux: default app via `xdg-open`

## Flow

1. Run `/ss`
2. Move with `↑` and `↓`
3. Toggle screenshots with `space`
4. Press `p` for system preview on current image
5. Press `enter`
6. Type prompt normally
7. Press `enter` again to send prompt with staged screenshots attached
