# Claude Pacer

Makes your Claude 5-hour limit last the full 5 hours.

When you use your limit faster than the time is passing, Claude Pacer makes Claude wait a little before its next step. When you are back on pace, the waiting stops. It works with percentages, so it doesn't matter which Claude subscription you have.

## How to use it

Double-click one of these:

- **Turn on**: starts pacing. Close and reopen chats that are already open.
- **Turn off**: stops pacing straight away, even if Claude is waiting at that moment.
- **Show my usage**: shows how much you have used and how much time has passed.

You need Claude Code (in VS Code or the terminal) and [Node.js](https://nodejs.org). If you move this folder, double-click **Turn on** again.

## What to expect

- Claude waits up to 4 minutes before a step, or up to 15 minutes if you are far ahead. You may see "Pacing your Claude usage" meanwhile.
- Your own messages are never held back. If you are ahead, Claude is told to work in smaller steps.
- It slows Claude down; it can't promise you will never reach the limit. Long answers without any steps, and chats on claude.ai or your phone, count towards the limit but can't be slowed down.
- It paces the 5-hour limit only. The weekly limit is shown but not paced.

## Changing the pace

Open `settings.json` in this folder:

| Setting | Meaning |
|---|---|
| `headStartPercent` | How much you can use right away, before any waiting |
| `finishAtPercent` | How much should be used when the 5 hours end |
| `longestWaitMinutes` | Longest wait before one step |
| `longestWaitWhenFarAheadMinutes` | Longest wait when you are far ahead |
| `farAheadPoints` | How many percentage points count as "far ahead" |

## Privacy

It reads Claude Code's own files on your computer and asks Claude Code for your percentage with the free `/usage` command. It doesn't read your login and sends nothing anywhere else. Turning it on adds two entries to Claude's settings file; turning it off removes them. A copy of the settings from before the last change is kept in the `data` folder.

To check that it works, run `node test.mjs`.
