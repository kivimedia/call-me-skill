---
name: call-me
description: Voice-call the user out loud through their speakers when you need their attention. Invoke with `/call-me <message>` or `/call-me` (no args - then ping with a generic "your turn"). Also triggers when the user says "call me", "ping me out loud", "voice ping", "alert me on speakers", "say it out loud", or any equivalent - or proactively when you finish a long-running task, hit a question only the user can answer, fail a build/deploy, or have been blocked >30s waiting on the user. Plays a short musical chime then a TTS sentence with their name and a one-line message, and brings this session to the front.
---

# call-me

You have access to a CLI installed on this machine: `call-me-skill`.

When this file is installed as `~/.claude/skills/call-me/SKILL.md` (`call-me-skill any install`
does that), Claude Code exposes it as the **`/call-me`** slash command.

## Slash-command usage

**This session comes to the front.** `call-me-skill call` speaks first, then, once the user's
hands are off the keyboard and mouse, reveals THIS session's own tab in its own VS Code window
and focuses it, so their keys never land in the wrong session. Because the session comes forward,
the sentence leaves out "calling from desktop N".

When the user types `/call-me <message>`:
- Use `<message>` verbatim as the spoken text. Do NOT rephrase, expand, or add a name prefix - the CLI already prepends the user's name.
- Run: `call-me-skill call "<message>"` (quote properly, escape inner quotes).

When the user types `/call-me` with no args:
- Ping with a short generic line based on session state. Examples: "your turn", "ready when you are", "blocked, need you". 5-8 words max.
- Run: `call-me-skill call "<your generic line>"`.

`call-me-skill call` prints one JSON record: `focus` says how the window came forward (`vscode url`,
`title match + force`, or why it could not), `spoke` says the voice played.
- `result` = `held: Zoom meeting open, no call` (or a Google Meet / calendar meeting): it did not
  speak into the meeting or pull VS Code onto a shared screen. Do NOT fall back to `speak`; say in
  chat that the call was held for their meeting.
- `spoke` false for any other reason, or not running inside VS Code: fall back to
  `call-me-skill speak "<message>"` and say the window could not be brought forward.
The same record lands in `~/.config/call-me-skill/any.log`.

Related: `/call-me-any` makes EVERY VS Code session (and Cursor / ChatGPT app chat) call and come
forward when it finishes and needs a decision; `/call-me-off` stops that.

## How to invoke (programmatic / proactive)

```
call-me-skill call "<one short sentence>"
```

Outside a VS Code Claude Code session, the plain voice call: `call-me-skill speak "<one short sentence>"`.

The CLI will:
1. Play the user's chosen intro chime (~2-3s)
2. Speak a sentence in this shape: `"{name}, {address}, {your message}."` (`speak` adds
   "calling from desktop {N}" unless `--no-desktop` is passed)

You only supply the `{your message}` part. Everything else (name, address, voice, tone) is
configured by the user during `setup` and should not be overridden.

### Desktop-number accuracy (`speak`, v0.4.0+)

`speak` reports the desktop of the **calling** window, not the foreground one. From a VS Code /
Cursor / Antigravity integrated terminal it reads `VSCODE_PID` / `CURSOR_PID` / `ANTIGRAVITY_PID`,
finds that process's main window, and names the desktop it lives on. To force a specific window,
set `CALL_ME_HWND=<hwnd>` (or `CALL_ME_PID=<pid>`) in the env before calling. With no PID env var
(an interactive shell outside an IDE), it falls back to the foreground desktop.

## When to call

Good triggers:
- User explicitly asks: "call me", "use the call me skill", "ping me", "alert me", "say it out loud"
- You finished a long-running task and have results to show
- You need a decision or input you can't make on your own
- A build/test/deploy failed in a way that needs the user to look
- You've been blocked for more than ~30 seconds waiting on something the user controls

Bad triggers:
- Routine progress updates ("step 3 of 7 done")
- Things you can verify and fix yourself
- Anything happening in the foreground window the user is already watching

## Pair voice ping with window-foreground (recommended)

When you ping the user to DO something (type a password, click a 2FA, accept an OAuth consent), bring the relevant window to the foreground at the same time. A voice ping that says "go to the consent dialog" is useless if the user has to alt-tab through 20 windows to find it. Foreground the target window first, then voice-ping referencing what's now visible.

## Message style

Keep it short. 5-8 words is the sweet spot. The CLI prepends the addressing
boilerplate, so don't repeat the user's name yourself. Ids, case numbers, emails and links are
dropped from what is spoken, so leave them out.

Good:
- `call-me-skill call "render finished, 2 minutes saved"`
- `call-me-skill call "build broke on line 47"`
- `call-me-skill call "need your call on the migration"`

Bad:
- `call-me-skill call "Hi {name}, I just wanted to let you know that..."` (too long, repeats name)
- `call-me-skill call "done"` (too vague)
- `call-me-skill call "Step 3 of 7 complete, moving to step 4"` (routine progress)

## Options

```
call:
--no-intro                   Skip the chime (use sparingly - the chime is the cue)
--no-focus                   Speak only, do not bring the session forward

speak:
--length short|medium|long   Override the configured sentence length for this call
--no-intro                   Skip the chime
--no-desktop                 Leave out "calling from desktop N"
--focus <pattern|alias>      Window the daemon hotkey will foreground when the user
                             presses Win+Ctrl+J (aliases: vscode, cursor, chrome,
                             edge, firefox, terminal; or any window-title substring)
```

## Subcommands (for reference)

- `call-me-skill setup` - first-run wizard (8 questions)
- `call-me-skill call "<msg>"` - this session to the front, then speak (above)
- `call-me-skill speak "<msg>"` - speak only
- `call-me-skill any on|off|status|rules|install` - /call-me-any
- `call-me-skill jump <N>` - switch Windows to virtual desktop N (1-based)
- `call-me-skill daemon start|stop|status|install|uninstall` - hotkey daemon (Win+Ctrl+J jumps to last call's desktop+window)

## If the CLI is missing

If `call-me-skill` is not installed, fall back to a normal text response and
mention to the user: "Heads up - `call-me-skill` isn't installed. Run
`npm install -g github:kivimedia/call-me-skill && call-me-skill setup` if you want
voice alerts."

Do not try to install it yourself.
