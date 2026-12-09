# call-me-any

`/call-me-any` = any Claude Code session in a VS Code window, any Cursor agent chat, and any
Codex chat in the ChatGPT desktop app that ends a turn needing your decision calls you
(through call-me-skill's voice) and brings that exact session or chat to the front.
`/call-me-off` stops it. Plain `/call-me` (`call-me-skill call`) uses the same code, so the
calling session always comes to the front.

Windows only (virtual desktops, Win32 focus, PowerShell). Node 22.5+ for Cursor chat titles
(`node:sqlite`); everything else runs on Node 20.

## Install

```
npm install -g @kivimedia/call-me-skill
call-me-skill setup                 # name, voice, chime (once)
call-me-skill any install           # skills + Claude Code hooks + VS Code link trust
call-me-skill any install --codex   # optional: the ChatGPT desktop app too
```

Then type `/call-me-any` in Claude Code (or run `call-me-skill any on`).
`call-me-skill any status` checks every piece and prints the last five decisions.

## How it decides

- `detect.mjs` reads the turn's final message: one-word reply offers ("say **all**",
  "reply **yes**", "Send it = ..."), numbered reply options, a closing question, or "waits on
  you" / "your call" in the last two sentences. A sentence that only describes ("When a session
  needs your decision, ...") does not count, fenced code is ignored, and "nothing waits on you"
  cancels the weak signals. AskUserQuestion always calls.
- Not done = no call: a message saying work is still running, or a background command, async
  subagent or Monitor with no final result in the transcript (last 3 hours).
- After a short settle wait it re-reads the transcript: you already replied, or the session kept
  working (another Stop hook blocked the stop) = no call. The same ask never calls twice.
- You are looking at that session (its tab in front, PC touched in the last minute) = no call.

## Quiet hours and meetings

Rules live in `~/.config/call-me-skill/any-rules.json` and survive off/on
(`call-me-skill any rules --quiet HH:MM-HH:MM|off --meetings on|off --calendar primary|off --tz Area/City --gap <seconds>|off`).

- Quiet hours (default 23:00-07:00, this machine's time zone): skip, never hold.
- Back-to-back calls (`--gap`, default 0, max 60): calls already take turns; with a gap, the next
  call waits that many seconds after the previous call ended, so you can answer the session you
  were just moved to before the next one moves you. The skip checks run after the wait.
- Meeting = a Zoom meeting / share window or a Google Meet window ("Meet - abc-defg-hij"), or,
  with `--calendar`, a meeting on your Google calendar now (other attendees, a video link, or a
  meeting-style title such as "Sam / <your name>"; task blocks, all-day, "free", declined and
  0-length events do not count). The call is held until it ends, then made if the ask still
  stands; a hold that runs into quiet hours is dropped. VS Code holds are capped by the hook
  timeout (2 h), Cursor / ChatGPT holds at 8 h.
- The calendar is read with the [Google Workspace CLI](https://github.com/googleworkspace/cli)
  (`gws`, signed in), cached 10 minutes. Point `meetings.gws` in the rules file at another
  command (`["node", "C:/path/run-gws.js"]`) if it is not found on its own. Add your own meeting
  words with `meetings.titleWords`.
- Never edit the live rules file to test: held hooks poll it every 15 s. Set `CALL_ME_ANY_RULES`
  to a scratch file.

## How the right VS Code window is found

Claude Code's registry `~/.claude/sessions/<pid>.json` gives the session's claude.exe pid. Its
parent is that VS Code window's extension host. VS Code writes "Started local extension host
with pid N." to `%APPDATA%\Code\logs\<run>\window<ID>\renderer.log`. The id goes into
`vscode://anthropic.claude-code/open?session=<id>&windowId=<ID>`: VS Code routes on `windowId=`,
the extension reveals that session's tab, and the window force-focuses after handling the link.
Fallback: the one VS Code window whose title shows the session's tab, foregrounded directly.

The VS Code user setting `"extensions.confirmedUriHandlerExtensionIds": ["anthropic.claude-code"]`
(set by `any install`) stops an "Allow?" dialog from appearing in a window you may not be looking at.

## Cursor and the ChatGPT app

- **Cursor** runs the Claude-format hooks in `~/.claude/settings.json` itself, so the same Stop
  hook fires there (`hook_event_name: "stop"`, with `cursor_version`, `conversation_id`, `status`
  and a `.jsonl` transcript). Nothing extra to install. Opens the chat with
  `cursor://anysphere.cursor-deeplink/background-agent?bcId=<conversation_id>`.
- **ChatGPT app (Codex)**: two hooks in `~/.codex/hooks.json`, `Stop` and `PermissionRequest`,
  installed AND trusted by `install-codex-hooks.mjs` (Codex runs no untrusted hook; editing the
  command un-trusts it, so re-run the installer). The command is
  `if (Test-Path '<flag>') { node '<hook>' --app codex }`: with the mode off, node never starts.
  Opens the chat with `codex://threads/<session_id>`.
- Scope: only chats inside the real apps call. The process tree above the hook must be shells,
  then Cursor.exe (or codex.exe then ChatGPT.exe). Headless `codex exec`, Codex inside VS Code
  and `cursor-agent` in a terminal never call (`lib/apps.mjs` `scope()`).
- Both apps wait for their hooks, so the hook only decides "is this an ask" and hands off: one
  start of `lib/cmahelper.exe` (compiled once from `cmahelper.cs` with the .NET Framework `csc`)
  records the process tree while the hook is alive and starts `app-worker.mjs` hidden, outside
  the app's job object. Without `csc`, a slower PowerShell path does the same.

## Files

- `hook.mjs` - the global hook (Stop + PreToolUse AskUserQuestion; Cursor and Codex too). Off = exits at once.
- `call.mjs` - find the session's window, speak, wait for idle hands, reveal + focus. `call-me-skill call`.
- `detect.mjs` - does the final message need you? Pure, tested.
- `toggle.mjs` - `call-me-skill any on|off|status|rules|install`.
- `install.mjs` - skills, Claude Code hooks, VS Code link trust. `install-codex-hooks.mjs` - the ChatGPT app.
- `app-worker.mjs` - Cursor / ChatGPT path: `appHook()` in the hook, the worker when run as a script.
- `lib/apps.mjs` - payload routing, scope, transcripts, titles, chat links. Tested.
- `lib/session.mjs` - Claude Code session registry, transcript tail, ext host -> window id, spoken labels.
- `lib/rules.mjs` - quiet hours, meetings, calendar. Tested.
- `lib/state.mjs` - flag, log, lock, de-dupe (all in `~/.config/call-me-skill/`).
- `lib/win.ps1` + `lib/win.mjs` - Win32 helper (one PowerShell per call, DLL cached in `%LOCALAPPDATA%\call-me-any`).
- `lib/cmahelper.cs` + `lib/helper.mjs` - fast native helper (process tree, hidden detached launch).

## Tests

```
npm test                                   # unit tests (detect, session, apps, rules)
node any/test/apps-e2e.mjs                 # real hook + worker, dry, against live Cursor / ChatGPT processes
node any/test/hook-e2e.mjs <sessionId>     # real hook, dry, against a live VS Code session that ends on an ask
```

Dry run of the real hook (moves nothing, plays nothing): set `CALL_ME_ANY_DRY=1`.
