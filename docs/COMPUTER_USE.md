# Computer use

Any agent that is connected to Commander can operate websites and Mac apps. It needs no special model and no picture stream.

## Why it is quick

A usual agent looks at a picture, does one action, and looks again. Each round costs one turn of the model, and the model is the slow part. Commander removes the rounds:

- **An app is text.** `commander_computer_look` returns each button, field, row and text with a number and a name, usually in less than 0.2 s.
- **Many steps are one call.** `commander_computer_act` finds each target by name, waits until it is there, acts, checks the effect, and goes on. The reply shows only what changed.
- **Waiting is driven by events.** macOS tells the helper when an app changes. Nothing sleeps for a fixed time.
- **A task that repeats is one short call.** `save` stores the steps as a flow for all agents. `{{name}}` marks a value.

Steps are plain lines. An agent writes them in about half the time that it needs for objects:

```
Name = Zoë
Country = Switzerland
Newsletter = on
click Save
click Keep
wait Profile saved
```

`Field = value` sets a field, choice, checkbox, slider or file. `Field += text` adds text. `in "…"` names the row, card, dialog or section: `click Choose in "10:03"`. `try click Accept all` goes on if it is not there. Also: `wait gone Loading`, `read table`, `key cmd+s`, `open <address>`, `open back`, `hover X`, `drag A -> B`, `menu File > Export`. Objects (`{"do": "set", "on": "Name", "to": "Zoë"}`) work as before and allow `timeout_ms` and others.

## Websites

`app` can be an address: `"https://www.sbb.ch/en"`. The page opens in ego lite, the browser that the owner keeps for agents, with the owner's sign-ins. `"web"` is the page opened last, `"web sbb.ch"` a certain one, and `window` gives a page a name of its own, so that several agents can work on the same site. The page never comes to the front and does not need to be visible.

This way does not go through the screen or macOS at all. A small script runs inside the page, in a world of its own that the page cannot see. One look or one step takes some milliseconds instead of some hundred:

- **Check and click are one piece of work.** The script compares the element and the row around it with what the look saw, and presses it, before anything else in the page can run.
- **It waits for what the click set off.** A new page on its way, the requests that the click started, and the drawing after them; then it goes on at once. Four clicks on *Next* go through four pages, also on a slow server.
- **What is covered is not pressed.** A person could not press it either. The reply says what is in front.
- **Lists that websites draw themselves, live suggestions, shadow parts, frames of the same site, files, dialogs of the browser, new tabs and downloads** need no special steps. If a suggestion is exactly the text, it is chosen; otherwise the reply says what is offered.
- With `each`, every record begins on a fresh page, and `parallel` lets up to six pages work at once.

To operate the owner's own windows of a browser, name the browser as app.

| Example | Result |
|---|---|
| `{"app": "https://www.sbb.ch/en", "steps": "From = Basel SBB\nTo = Zürich HB"}` | The next connections with times and prices, 1.6 s in one run and 3.5 s in another (Bern to Genève), from opening the site to the answer, on 23 December 2026 |

## Steps

| Step | Meaning |
|---|---|
| `set` | Give a field, choice, checkbox or slider this value. Safe to repeat. |
| `click`, `double_click`, `right_click`, `drag` | `on` is a name ("Save", "button Save") or a number from a look ("#12"); `in` names the row or dialog around it. |
| `type`, `key` | Add text; press a shortcut such as `cmd+s`. A shortcut with a menu item runs through the menu, in the background. |
| `menu` | `File > Export > As PDF` |
| `open` | An app, a file or a web address; in a page also `back`, `forward`, `reload` |
| `wait` | Until a text appears, or with `gone` until it disappears |
| `read`, `scroll` | The full text of one element; `"on": "table"` gives every row, also those out of view, and a long table goes to a file; bring something into view |

If two things fit a name equally well, the call stops and lists them. It never guesses. If a step fails, the reply shows the screen at that moment, and the agent goes on from there. A number from a look is written with `#`, such as `#12`.

## Lists and long work

```json
{"app": "Practice", "each": "~/people.csv", "dialogs": {"new version": "Later"}, "steps": [
  {"do": "set", "on": "Name", "to": "{{name}}"},
  {"do": "click", "on": "Save"},
  {"do": "wait", "on": "Profile saved"},
  {"do": "read", "on": "field Name"}]}
```

`each` runs the steps once for every record: a list in the call, or a CSV, TSV or JSON file whose first line names the values. Missing values show before the first record. `on_fail: "next"` goes on after a failure, and stops if most records fail. `dialogs` answers a dialog that may appear at any time. What `read` finds comes back as one table.

A process of its own does the work, so it goes on when the agent's program ends. If it takes longer than one call can wait, the state is `running`; call again with `run`. `stop: true` ends it before the next record.

Before each record a journal says on the disk that it begins, and afterwards how it ended. If the process dies, the record in progress is reported as uncertain, with the step it had reached. `resume: true` goes on with the next record. No record is ever done twice by itself.

## Access

Agents have full access: every app, web page and field on this Mac, with no questions. They bring their own rules with them. Two things stay closed:

- **The remote desktop of Die Mobiliar (Citrix).** It shows other people's data. `"allow": ["com.citrix"]` opens it.
- **Buttons that answer an AI agent's own permission question,** in Claude, ChatGPT, Codex, T3 Code, Antigravity and their web pages. Everything else in these programs is open. The rule reads the name of the button; it does not cover answers by keyboard or in a terminal.

These rules protect the work, not the access:

- **Your keyboard and mouse.** Nearly everything works in the background, also behind a full-screen app. Opening a drop-down list, real clicks and real keys need a moment of the real input. They wait until you have not touched keyboard or mouse for about a second, and stop with `USER_ACTIVE` if you go on. Then your app comes back to the front.
- **Your app stays in front.** Many apps jump to the front by themselves when they show a dialog. If that follows a background step, your app gets the front back at once. If you clicked, or used the command key, it stays as you chose.
- **The right element or nothing.** A list can sort itself anew between looking and clicking, and its rows are used again for other content. Right before each action the helper reads the element, and the row around it, once more. If it shows something else, nothing is pressed and the engine looks again. A real click also needs the window of the right app under it. Real typing also needs the target itself to have the keyboard, not another window of the same app.
- **An open list never stays open.** After three seconds it is closed.
- **Stop.** While an agent works, a "● Commander" sign is in the menu bar. *Stop* holds for two minutes, *No computer use for one hour* for an hour. Only your own hand can lift it.
- **One agent for each app at a time.** A second agent waits and then gets `APP_BUSY`. Agents in different apps work at the same time.

If you want less access, create `~/.config/navish-commander/computer.json`:

```json
{"ask": "chat", "hideSecrets": true, "block": ["com.apple.mail"], "lookOnly": ["com.apple.systempreferences"], "blockWords": ["salary"]}
```

`ask` makes buttons that send, publish, delete, pay, sign or give a right stop with `needs_approval`, and Return in a chat; the agent has to ask you and repeat the step with `approved: true`. This depends on the agent being honest. `hideSecrets` keeps password and code fields closed. `blockWords` hides rows, tabs, pages and windows with such a word, and then there are no pictures of that window.

## Parts

`computer.mjs` holds the plan: matching, steps, text. `native/hands.swift` holds the eyes and hands: Accessibility, menus, screen capture and text recognition on the Mac itself. It is compiled on your Mac at the first use (Apple's command line tools), listens on a private Unix socket for your user only, uses no processor time when idle, and ends after ten quiet minutes. A LaunchAgent (`io.navish.commander.computer`) starts it on demand. All agents share it, so macOS asks for one permission: Node.js needs *Accessibility* and *Screen Recording* under Privacy & Security. Note that this permission then holds for every program that runs in the same Node.js.

Windows in other spaces are reached with a call that Apple does not document (`_AXUIElementCreateWithRemoteToken`). If Apple removes it, only these windows stop working.

## Measured

All on 23 December 2026 on an M1 with 16 GB that was busy with other work.

**Speed on a website.** Load average about 11, one run each, the same agent (Claude) and the same task: a booking on a local page in ego lite with seven actions and a search that takes the page 0.7 s. The clock runs from the first request to the last answer.

| Way | Rounds | Wall clock | Of this in Commander |
|---|---|---|---|
| Picture, one action at a place in the picture, next picture | 8 | 21.4 s | 6.2 s |
| One look, then all steps in one call | 2 | 3.8 s | 1.2 s |
| Saved flow | 1 | 1.0 s | 1.0 s |

Both ways use the same fast engine, so the first one is faster here than in the older table below. The time that the agent needs before its first request is not in the table; it is 2 to 3 s for each way and matters most for the saved flow. What remains is almost only the agent itself (about 2.5 s for each round) and the page.

**The same booking for 60 records** (`each` with `parallel: 6`, 480 steps): 19.9 s, 60 of 60 right. One after the other with pictures this would take about 20 minutes; that is calculated from the table and not measured.

**Speed in a Chrome window, through macOS (version 1.8).** Load average 16 to 28, one run each, the same agent (Claude) and the same task: a travel form on a local page in Chrome with eight actions and a 0.7 s delay.

| Way | Rounds | Wall clock |
|---|---|---|
| Picture, one action, next picture | 9 | 39.1 s |
| One look, then all steps in one call | 2 | 8.2 s |
| Saved flow | 1 | 4.2 s |

The first way already used names for its targets, so it is a favourable baseline. This is one small task and no benchmark. It says nothing about OSWorld and cannot be compared with OpenAI's published numbers for Skydive, which come from a model that watches live video.

**Correctness.** A simulated app sorts its table, renews its elements, opens dialogs and answers late, all at random, and writes down what was really pressed. On the same 1,000 tasks with 6,990 steps, version 1.8.0-rc.1 pressed something wrong 55 times and something twice 4 times; now both are 0. Then 12,000 more tasks with 84,936 steps at three levels of disturbance: 0 wrong, 0 twice, 0 reported as done but missing. In 2,073 tasks it stopped, because an unexpected dialog was in the way or the target did not come. On the real Mac, 80 clicks in a table that sorts itself: 0 wrong; at two sorts per second 40 of 40 done, at eight per second 28 of 40, and 12 stops.

**Websites, simulated.** A page sorts its rows, renews its elements, switches buttons off for a moment and puts windows over them, all at random and every 15 ms on average, and writes down what was really pressed and typed. 900 tasks with 4,829 steps: 0 wrong, 0 twice, 0 missing, 0 stops. Without the check before the click, 40 of the same tasks had 6 wrong and 8 missing actions. `node scripts/web-fuzz.mjs` repeats this; it needs a Chrome.

**Lists and parallel work, on the real Mac.** 60 records with four steps each ran as one piece of work, at 0.5 to 0.9 s per record depending on the load. With the process killed in the middle and resumed: 59 records done, 1 reported as uncertain, none done twice. Five agents in five apps, 45 steps: 17.2 s one after the other, 2.8 s at the same time (this includes changes of the load), and the front and the keyboard were never taken.

`node scripts/computer-practice.mjs --mouse` runs the whole practice test on a Mac. `node scripts/computer-stress.mjs` runs the restless table, the parallel agents and the long lists. The practice app writes down what really happened, and the tests compare. `node scripts/computer-fuzz.mjs` runs the simulated app anywhere.

## Limits

- An agent must know or see the steps. In an unknown app it needs a look first, and more calls.
- Programs that draw their own surface (games, some design tools) are read through text recognition. Their clicks need the real mouse.
- No voice, no live video and no drawing on the screen.
- Tables are read at the speed of the app: 1 to 5 s for 200 rows with four columns, depending on the load. Asking in parallel does not help, because an app answers one question at a time.
- In Mac apps, drop-down lists have to be opened. Neither native lists nor lists in a Chrome window accept a value directly, and keys sent to a background window do not arrive. Websites opened by address do not have this limit.
- A Chrome window that was never visible does not give its page to other programs. Use the address instead.
- Parts of a page that come from another site (some payment and sign-in frames) are named but cannot be read or used yet.
- Clicks on a page are made by the script. A few sites accept only the real mouse; canvas areas and `drag` use it.
- In Mac apps there is about a millisecond between the last check of an element and the press in which a list could still move. On websites there is none.
- A page can hide any effect behind a harmless word. The labels are read, not the program behind them.
