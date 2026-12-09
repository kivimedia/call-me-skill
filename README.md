# call-me-skill

> Claude Code calls your name out loud when it needs your attention.

You're deep in another window. Claude finishes a long task, hits a question
it can't answer, or fails a build. Instead of a beep you might miss, it plays
a short musical sting and says:

> "Ziv, my man, calling from desktop 2: render finished."

Built for Windows. Uses your existing ElevenLabs voice for TTS and ships with
10 pre-bundled Lyria 2 intro chimes you audition during setup.

**v0.2 (new):** background hotkey daemon. Double-tap Ctrl to jump straight to
the desktop + window that called you. Win+Ctrl+1..9 to jump to any desktop
(works around the broken built-in shortcut).

## Why

Beeps blend in. A short chime + a real voice saying your name + which desktop
the calling window is on cuts through everything else you're doing. The
desktop number tells you exactly where to look. With the v0.2 daemon running,
you don't even need to look - just double-tap Ctrl and you're there.

## Install

```bash
npm install -g @kivimedia/call-me-skill
call-me-skill setup
```

The wizard asks 8 questions:

1. **Your name** - what Claude calls you ("Ziv")
2. **Your gender** - shapes complimentary phrasing ("you nailed it" vs "she nailed it")
3. **Helper gender** - male / female / neutral, drives the addressing style ("my man" / "my dear" / "friend")
4. **Sentence length** - short / medium / long
5. **Intro music** - audition any of the 10 bundled Lyria chimes, pick one or `none`
6. **ElevenLabs API key** - get one at <https://elevenlabs.io/app/settings/api-keys>
7. **Voice picker** - lists the voices in your ElevenLabs account; the default Adam voice is excluded so you have to pick something distinctive
8. **Test alert** - plays a "setup complete" call so you can hear the result end to end

Config lives in `~/.config/call-me-skill/config.json`. Secrets go in
`~/.config/call-me-skill/.env` with `0600` perms. Nothing is ever written to
the repo.

## Use

### From the command line

```bash
call-me-skill speak "render finished"
# Plays: <chime> "Ziv, my man, calling from desktop 2: render finished."
```

Options:

```
--length short|medium|long   Override the configured sentence length
--no-intro                   Skip the intro chime
```

### Hotkey daemon (v0.2)

```bash
call-me-skill daemon start    # background process, survives terminal close
call-me-skill daemon status
call-me-skill daemon stop
```

Once running, two hotkeys work globally:

- **Double-tap Ctrl** within 400ms -> jumps to the desktop + window of the
  *last* `speak` call. The double-tap state machine resets on any other key
  press, so Ctrl+C / Ctrl+V / Ctrl+T won't trigger it accidentally.
- **Win+Ctrl+1..9** -> jumps to desktop 1..9. (The built-in Windows shortcut
  for this is unreliable on some machines.)

Manual jump (no hotkey):

```bash
call-me-skill jump 5    # jump to desktop 5
```

The daemon writes a log to `~/.config/call-me-skill/daemon.log` so you can
see what it's doing. PID lives at `~/.config/call-me-skill/daemon.pid`.

### From Claude Code: `/call-me` and `/call-me-any` (v0.5)

```bash
npm install -g @kivimedia/call-me-skill
call-me-skill setup
call-me-skill any install          # add --codex for the ChatGPT desktop app
```

`any install` puts three skills in `~/.claude/skills/`, adds two async hooks to
`~/.claude/settings.json` (backed up first), and lets VS Code open Claude Code
session links without an "Allow?" dialog.

- **`/call-me <message>`** - the session calls you, then brings its own tab in
  its own VS Code window to the front once your hands are off the keyboard
  (`call-me-skill call "<message>"`). Bare `/call-me` = a short "your turn".
- **`/call-me-any`** - from now on, ANY Claude Code session in VS Code, any
  Cursor agent chat and any ChatGPT app (Codex) chat that finishes a turn and
  needs your decision calls you and comes to the front: "Sam, my man, the
  pricing page session needs your decision." It stays quiet while work is
  still running, when you already answered, when you are looking at that
  session, during quiet hours (default 23:00-07:00), and holds the call while
  a Zoom or Google Meet window is open (optionally also while your Google
  calendar shows a meeting).
- **`/call-me-off`** - turns `/call-me-any` off. `/call-me` keeps working.

```bash
call-me-skill any status                          # health check + last decisions
call-me-skill any rules --quiet 22:30-07:30       # or --quiet off
call-me-skill any rules --calendar primary        # needs the gws CLI signed in
call-me-skill any rules --gap 10                  # 10 s between back-to-back calls
```

No AI tokens are spent deciding when to call; each new spoken sentence uses
ElevenLabs credits and repeats come from a local cache. How it decides, and
how the right window is found: [any/README.md](./any/README.md).

## How it works

1. **Compose** - reads your config, picks a random phrasing template for your
   helper gender + chosen length, substitutes `{name}`, `{address}`,
   `{desktop}`, `{message}`.
2. **Detect desktop** - finds which desktop the **calling process** lives on.
   When invoked from a VS Code / Cursor / Antigravity terminal (which sets
   `VSCODE_PID` / `CURSOR_PID` / `ANTIGRAVITY_PID` automatically), the CLI
   resolves that PID's main-window HWND and asks
   `IVirtualDesktopManager::GetWindowDesktopId(hwnd)` for its desktop GUID,
   then matches against
   `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops`.
   This is the *correct* answer when an automated agent like Claude Code
   calls `speak` from a different desktop than the one the human is currently
   looking at. To force a specific PID, set `CALL_ME_PID=<pid>` in env. When
   no PID env var is set (interactive shell, manual CLI use), falls back to
   the foreground-desktop registry lookup. Also captures the foreground
   window handle (used by the daemon to jump back).
3. **TTS** - sends the sentence to ElevenLabs with your chosen voice.
4. **Play** - PowerShell `System.Windows.Media.MediaPlayer` plays the intro
   chime then the speech, back to back. End users only hear the first ~2-3s
   of each 30s Lyria clip - playback is capped at the queue level.

## Roadmap

v0.1 (shipped):
- [x] CLI: `setup`, `speak`
- [x] 10 bundled Lyria intro chimes
- [x] ElevenLabs voice picker (excludes default Adam)
- [x] Gender-aware phrasing templates (3 helpers x 3 lengths)
- [x] Windows desktop number detection

v0.2 (shipped):
- [x] **Hotkey daemon** - background process that listens for:
  - [x] Double-tap Ctrl: jump to the desktop + window of the last call
  - [x] Win+Ctrl+1..9: jump to desktop N (works around the broken built-in shortcut)
- [x] **`jump <N>`** subcommand for manual desktop switching
- [x] No native binary needed - desktop switching uses synthetic Win+Ctrl+Arrow
  keypresses via `SendInput`, so we ship pure Node + PowerShell

v0.3 (next):
- [ ] **Voice mode toggle** - `call-me-skill mode on|off`. When on, Claude
  Code's Stop hook auto-fires `speak` with a short summary every time the
  agent stops.
- [ ] **macOS / Linux** support (Mission Control / GNOME Activities)
- [ ] **npm publish** to `@kivimedia/call-me-skill`
- [ ] **Configurable hotkeys** - let users rebind double-Ctrl to triple-Alt etc.

v0.5 (this release):
- [x] **`call-me-skill call`** - the calling Claude Code session comes to the
  front (its own tab, its own VS Code window) after the voice
- [x] **`/call-me-any`** - every session, Cursor chat and ChatGPT app chat that
  needs your decision calls you; quiet hours and meeting holds
- [x] **`call-me-skill any install`** - skills + hooks in one step

## Maintainer notes

The 10 bundled intros are Lyria 2 generations. To regenerate them:

```bash
GOOGLE_VERTEX_SA_JSON_FILE=C:/path/to/sa.json npm run gen-intros
```

The service account needs `roles/aiplatform.user` on a project with the
Vertex AI API enabled and access to `lyria-002` in `us-central1`.

End users do **not** need any Google credentials - the WAVs ship with the
package.

## License

MIT (c) 2026 Kivi Media. See [LICENSE](./LICENSE).
