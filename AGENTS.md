# Bar Tracker: notes for Codex

**Read `CLAUDE.md` first: everything in it applies to you too.** It holds the layout, the rules
(Python is the reference, the parity commands that must all PASS, one sample format, keep every
raw recording) and the pod's hardware gotchas, and it is kept current as work lands. This file
only points there, so it can't go stale. (Until 2026-12-20 it was a copy of the October
CLAUDE.md that still said the firmware wasn't started.)

Then, for the big picture: `README.md`, `docs/roadmap.md`, and `docs/decisions.md` (why things
are the way they are; the newest entries are at the end, above "Proposed").

The short version of how Quentin wants to work, in case you read nothing else:

- Build mode: working code and clear steps, not exercises. Small steps that fit in one sitting.
- Casual and direct. Point out mistakes plainly. **Never use em dashes.**
- Simple, commented code. Explain the why in a sentence, not a lecture.
- Claude sessions may be working in this same checkout. Commit only your own files, by path, and
  never stash, reset or switch branches.
