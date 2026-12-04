---
name: call-me-off
description: Turn off /call-me-any, so Claude Code sessions in VS Code, Cursor chats and ChatGPT app (Codex) chats stop calling the user out loud on their own when they need a decision. Invoke with /call-me-off. Plain /call-me still works. Windows only.
---

# call-me-off

1. Run:
   ```
   call-me-skill any off
   ```
2. Reply in one line: off, sessions will no longer call on their own, `/call-me-any` turns it
   back on.

The hooks stay installed and do nothing while the flag file is gone, so turning it back on is
instant.
