# Computer use

Any agent that is connected to Commander can operate Mac apps, and web pages in them. It needs no special model and no picture stream.

## Why it is quick

A usual agent looks at a picture, does one action, and looks again. Each round costs one turn of the model, and the model is the slow part. Commander removes the rounds:

- **An app is text.** `commander_computer_look` returns each button, field, row and text with a number and a name, usually in less than 0.2 s.
- **Many steps are one call.** `commander_computer_act` finds each target by name, waits until it is there, acts, checks the effect, and goes on. The reply shows only what changed.
- **Waiting is driven by events.** macOS tells the helper when an app changes. Nothing sleeps for a fixed time.
- **A task that repeats is one short call.** `save` stores the steps as a flow for all agents. `{{name}}` marks a value.

```json
{"app": "Practice", "steps": [
  {"do": "set", "on": "Name", "to": "Zoë"},
  {"do": "set", "on": "Country", "to": "Switzerland"},
  {"do": "click", "on": "Save"},
  {"do": "click", "on": "Keep"},
  {"do": "wait", "on": "Profile saved"}]}
```

| Step | Meaning |
|---|---|
| `set` | Give a field, choice, checkbox or slider this value. Safe to repeat. |
| `click`, `double_click`, `right_click`, `drag` | `on` is a name ("Save", "button Save") or a number from a look ("#12"); `in` names the row or dialog around it. |
| `type`, `key` | Add text; press a shortcut such as `cmd+s`. A shortcut with a menu item runs through the menu, in the background. |
| `menu` | `File > Export > As PDF` |
| `open` | An app, a file or a web address |
| `wait` | Until a text appears, or with `gone` until it disappears |
| `read`, `scroll` | The full text of one element; bring something into view |

If two things fit a name equally well, the call stops and lists them. It never guesses. If a step fails, the reply shows the screen at that moment, and the agent goes on from there.

## What is yours stays yours

These rules are in the native helper (`runtime/app/native/hands.swift`). An agent cannot switch them off in a call.

- **Your keyboard and mouse.** Nearly everything works in the background, also behind a full-screen app. Opening a drop-down list, real clicks and real keys need a moment of the real input. They wait until you have not touched keyboard or mouse for about a second, and stop with `USER_ACTIVE` if you go on. Then your app comes back to the front.
- **Your app stays in front.** Many apps jump to the front by themselves when they show a dialog. If that follows a background step, your app gets the front back at once. If you clicked, or used the command key, it stays as you chose.
- **Clicks go to the right window or nowhere.** Before a real click, the helper checks that the window under this point belongs to the app.
- **An open list never stays open.** After three seconds it is closed.
- **Passwords.** Password fields are never read or filled.
- **Blocked apps.** Keychain and password managers, system security prompts, Citrix, Windows App, TeamViewer, and everything with "Mobiliar" or "Casepath" in an app name, window title or web address are neither read nor operated.
- **Read-only apps.** System Settings, Terminal, VPN and security software, and the Claude, ChatGPT, Codex, T3 Code and Antigravity apps can be read but not operated, so that no agent can approve its own request.
- **Stop.** While an agent works, a "● Commander" sign is in the menu bar. It has *Stop* and *No computer use for one hour*.
- **One agent for each app at a time.** A second agent gets `APP_BUSY`.

Buttons that send, publish, delete, pay, sign or give a right stop with `needs_approval` (rule in `computer.mjs`). The agent must ask you and repeat the step with `approved: true`. This depends on the agent being honest: Commander cannot see your answer. A saved flow never keeps an approval.

To change the lists, create `~/.config/navish-commander/computer.json`. The entries are beginnings of bundle identifiers:

```json
{"allow": ["com.apple.Terminal"], "block": ["com.apple.mail"], "lookOnly": [], "blockWords": ["salary"]}
```

`allow` removes an app from the read-only list. It cannot unblock a blocked app.

## Parts

`computer.mjs` holds the plan: matching, steps, text. `native/hands.swift` holds the eyes and hands: Accessibility, menus, screen capture and text recognition on the Mac itself. It is compiled on your Mac at the first use (Apple's command line tools), listens on a private Unix socket for your user only, uses no processor time when idle, and ends after ten quiet minutes. A LaunchAgent (`io.navish.commander.computer`) starts it on demand. All agents share it, so macOS asks for one permission: Node.js needs *Accessibility* and *Screen Recording* under Privacy & Security. Note that this permission then holds for every program that runs in the same Node.js.

Windows in other spaces are reached with a call that Apple does not document (`_AXUIElementCreateWithRemoteToken`). If Apple removes it, only these windows stop working.

## Measured

On 23 December 2026, M1 with 16 GB, load average 16 to 28, one run each, the same agent (Claude) and the same task: a travel form on a local page in Chrome with eight actions and a 0.7 s delay.

| Way | Rounds | Wall clock |
|---|---|---|
| Picture, one action, next picture | 9 | 39.1 s |
| One look, then all steps in one call | 2 | 8.2 s |
| Saved flow | 1 | 4.2 s |

The first way already used names for its targets, so it is a favourable baseline. This is one small task and no benchmark. It says nothing about OSWorld and cannot be compared with OpenAI's published numbers for Skydive, which come from a model that watches live video.

`node scripts/computer-practice.mjs --mouse` runs the whole practice test on a Mac. The practice app writes down what really happened, and the test compares.

## Limits

- An agent must know or see the steps. In an unknown app it needs a look first, and more calls.
- Programs that draw their own surface (games, some design tools) are read through text recognition. Their clicks need the real mouse.
- No voice, no live video and no drawing on the screen.
- Very long tables are slow to search beyond the visible rows (3 s for 200 rows in the practice app).
