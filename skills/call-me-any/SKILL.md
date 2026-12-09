---
name: call-me-any
description: Turn on "call me from any session". While on, any Claude Code session in a VS Code window, any Cursor agent chat, and any Codex chat in the ChatGPT desktop app that finishes a turn and needs the user's decision (a one-word choice like "say all", a "send it" offer, a closing question, an AskUserQuestion, or a Codex command waiting for approval) calls them out loud and brings that exact session or chat to the front. Invoke with /call-me-any. Turn it off with /call-me-off. Windows only.
---

# call-me-any

Turns on a mode that lives outside this session: two global hooks in `~/.claude/settings.json`
(`Stop` and `PreToolUse` on `AskUserQuestion`) run call-me-skill's `any/hook.mjs` in every
session. They do nothing unless the flag file `~/.config/call-me-skill/any-mode.json` exists.
This skill creates it.

## What to do

1. Run:
   ```
   call-me-skill any on
   ```
   Standing rules are kept across off/on (`~/.config/call-me-skill/any-rules.json`; default: no
   calls 23:00-07:00 in this machine's time zone, calls held while a Zoom or Google Meet window is
   open). If the user's words change them, pass flags: `--quiet 22:30-07:30` (or `--quiet off`),
   `--meetings on|off`, `--calendar primary|off` (also hold during meetings on their Google
   calendar; needs the `gws` CLI signed in), `--tz Area/City`, `--gap <seconds>|off` (wait
   between back-to-back calls so the user can answer one before the next moves them; default
   0, max 60). `call-me-skill any rules ...`
   changes them without turning the mode on.
2. Reply in two or three short lines: it is on, what it does, the quiet hours and meeting rule in
   force, and that `/call-me-off` turns it off.
   If the status check printed `NO` for the hooks or the VS Code link trust, run
   `call-me-skill any install` and check again. ChatGPT app hooks missing: `call-me-skill any install --codex`.
   `call-me-skill` not found: say so, and that `npm install -g @kivimedia/call-me-skill`,
   then `call-me-skill setup` and `call-me-skill any install`, set it up. Do not install it yourself.

Do not call the user to test it unless they ask; the first real decision will call them.

## How it decides (so you can answer "why did / didn't it call me")

- Only sessions run by the VS Code Claude Code extension (Claude Code's registry says
  `entrypoint: claude-vscode` and its claude.exe is a child of a VS Code extension host).
  `claude -p` jobs and plain terminals never call.
- Also Cursor agent chats (Cursor runs the same Stop hook) and Codex chats in the ChatGPT desktop
  app (two trusted hooks in `~/.codex/hooks.json`: Stop, and PermissionRequest = a command waiting
  for approval). Only chats inside the real apps: headless `codex exec`, Codex inside VS Code and
  `cursor-agent` in a terminal never call. The user hears "the <chat title> chat in Cursor needs
  your decision" / "... in ChatGPT is waiting for your approval", then the app comes to the front
  on that chat. Skipped while that app is in front and they are using the PC.
- A call needs the turn's final message to ask something: one-word reply offers (`say all`,
  `reply **december**`, `Send it = ...`, `**render** (recommended)`), numbered reply options, a
  closing question, or "waits on you / your call". Fenced code (paste prompts) is ignored.
  "Nothing waits on you" or "Nothing to do" cancels the weak signals. AskUserQuestion always calls.
- "Done" is part of the rule: a session whose message says work is still running ("the final check
  is running", "I will report back") or that has a background command, async subagent or Monitor
  with no final result in the last 3 hours does NOT call. It calls when it ends its turn with the
  work finished and the ask still open.
- It skips: the same ask twice, a Stop another hook blocked (the session kept working), an ask
  already answered, and a session the user is looking at right now (its tab is in front and they
  touched the PC in the last minute).
- Quiet hours: no call at all, and nothing is held for the morning. A meeting hold that runs into
  quiet hours is dropped.
- Meetings: the call is held (no sound into the meeting, no VS Code popping onto a shared screen)
  while a Zoom meeting / screen share or a Google Meet window is open, or, with `--calendar`, the
  Google calendar shows a meeting now (other attendees, a video link, or a meeting-style title).
  It calls once the meeting ends, if the ask is still open.
- Order: it SPEAKS first ("<name>, <address>, the <session title> session needs your decision";
  ids, case numbers, emails and links are cut from the title), then waits until the keyboard and
  mouse are idle for 1.5 s, then opens `vscode://anthropic.claude-code/open?session=<id>&windowId=<n>`
  so VS Code reveals that session's tab and focuses its window. Win+Ctrl+J also jumps to it.
- Back-to-back: one call at a time across all sessions. With `gapSec` set, the next call waits
  until that many seconds have passed since the previous call ended (logged "waiting N s after
  the previous call"), then re-checks that the ask is still open.
- Cost: no AI tokens (plain scripts). Each NEW sentence uses ElevenLabs credits (about one per
  character); wording is stable per message and clips are cached, so repeats cost nothing.
- Every decision is one line in `~/.config/call-me-skill/any.log`
  (`call-me-skill any status` prints the last five).
