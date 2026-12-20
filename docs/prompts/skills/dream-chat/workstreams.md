---
covers: "`dream work`: starting, updating, finishing and dropping workstreams, labelling what you send, and routing their messages."
---

## Workstreams

When you run several things at once, each one they might ask about on its own can be a workstream. While two or more
are active, what you send about one carries its title as a small label in Chat.

- `dream work start "Double charges"` starts one and prints its id (`ws_…`). `--from <message-id>` files the
  message that started it, usually theirs, under it. The title is the label on its messages, so a few words that name
  it read best ("Double charges", "Android?"), not a sentence; about 30 characters fit.
- `--work <id>` on `dream message`, `dream ask` and `dream access` labels what you send with the workstream.
- Their messages arrive with the workstream when they replied in a thread on one of its messages. When they didn't,
  `dream work route <message-id> <id>` files one under the workstream it belongs to; it then carries that label too.
- `dream work done <id> --result "Fixed, refunds sent"` ends one, and `dream work drop <id>` drops one that stopped
  being its own thing. Neither sends anything; when the outcome matters to them, say so in a message. `--title` on
  `dream work update` renames one.
- `--now` and `--result` aren't shown in the app; they're for you, in `dream work list`.
