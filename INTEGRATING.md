# Integrating ZeroSignal Connect into another app

This file is for whoever is adding ZeroSignal Connect to an app of their own
with this repository as the example: a developer, or a coding agent working
for one. It says what to read, what to copy, what to write yourself, and what
can't be tested without the developer.

"You" below is whoever is doing the work. "The developer" is the person whose
app it is.

## Read first

1. [ZeroSignal Connect](https://docs.zerosignal.ai/building-apps/connect):
   what a spending grant is, `connect()`, building a `Client`, and sending one
   paid request.
2. [Build an assistant into your app](https://docs.zerosignal.ai/building-apps/assistant):
   tools, approvals, costs and ticket slots, explained with this repository's
   code.
3. This repository's [`README.md`](./README.md). Its table "What it shows"
   maps each pattern to its file.

The SDK is `@txnlab/zerosignal`. Install the version this repository's
`package.json` pins, and `algosdk` at the version beside it. Where these
sources and what you remember of the SDK disagree, the code here is right: it
is what runs at <https://zs-assistant-demo.vercel.app>.

## Ask the developer before you start

- What the assistant should see: which of the app's data, and how much of it
  goes with each question.
- What it may change, and which changes need the user's approval. Unless told
  otherwise, every change does.
- Where the grant token is kept (rule 3 below).
- The name users will see in the ZeroSignal window, and the balance to
  suggest. This app suggests $0.50.
- Whether the app needs particular models. Pass their ids to `openConnect` as
  `models`, and the window has the user pick an operator that serves one. This
  app works with any model that uses tools, so it passes none.
- The HTTPS address the app will be tested on.

## What you can't test yourself

- **Connecting needs the developer.** The ZeroSignal window asks for the
  user's passkey and moves real USDC on Algorand mainnet. You can't approve it.
- **`localhost` can't connect on mainnet**, and neither can an IP address. A
  real connect needs the app served over HTTPS: a deployment, or a tunnel to
  the developer's machine.
- **The grant belongs to the origin.** A new preview URL for each deployment is
  a new grant to fund each time. Test on one stable address.

So build and unit-test against a fake `Client` (`src/zs/testing.ts`, and the
tests beside each file, show how), then give the developer the list under
"Hand over" to run by hand.

## Copy `src/zs/`

`src/zs/` is the ZeroSignal half. It knows nothing about this app and imports
no UI framework: its only dependencies are `@txnlab/zerosignal` and
`algosdk`. Copy the directory whole, tests included, and change three things:

- **The names that start `zs-assistant-demo:`** in `grant.ts`, `journal.ts` and
  `client.ts` (two storage keys and a lock name). Use your app's name. Drop
  `OLD_KEY` in `grant.ts`, which only cleans up after an older version of this
  app.
- **The two `import.meta.env` reads in `client.ts`**, for the network and the
  Connect window's address. Outside Vite, read them from your own build-time
  configuration. Never take the Connect address from the page's URL.
- **The model preference and limits at the top of `models.ts`**, if the
  developer wants others.

It already does the things that are easy to get wrong. Keep them when you
change it:

| What it does                                                                                                                    | Where          |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Opens the Connect window; builds the `Client` with the grant token, a ticket journal and a cap on what one ticket may set aside | `client.ts`    |
| Lets one tab at a time use a grant                                                                                              | `client.ts`    |
| Reads what is left to spend, and tells a grant switched off from one that can't be read                                         | `balance.ts`   |
| Sends one paid turn with an output limit, and reads a stopped turn to its end so that it settles                                | `turn.ts`      |
| Runs the tool loop, with a bound on rounds and on calls per round                                                               | `tool-loop.ts` |
| Makes each turn wait for a free ticket slot                                                                                     | `slots.ts`     |
| Picks the models, and refuses overpriced nodes                                                                                  | `models.ts`    |
| Turns an SDK error into one line for the user                                                                                   | `errors.ts`    |

## Write your app's half

`src/assistant/` is this app's half. Use it as the model for yours, not as
code to copy:

| File                       | What yours does                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `system-prompt.ts`         | The rules the model works under                                                                                        |
| `context.ts`               | A short summary of the app's data, built fresh for each question                                                       |
| `tools.ts`, `tool-args.ts` | The tools, and a check of every argument the model sends before use                                                    |
| `approvals.ts`             | What a change tool proposes, and applying it once the user approves                                                    |
| `untrusted.ts`             | Fencing text the app did not write                                                                                     |
| `chat.ts`                  | The conversation: history, Stop, New chat. It imports only `src/zs` and the system message, so most of it carries over |

Then the interface. `src/ui/assistant/session.ts` is plain TypeScript and
holds the lifecycle: starting, connecting, the balance, the slots notice,
stopping. `session-context.tsx` binds it to React and adds the two page
events in rule 4.

In a React app, the components beside them carry over too: the connect form,
the balance chip, the conversation and the approval card. Copy them, change
the wording, and style their class names yourself (`src/styles.css` does it
here). In another framework, keep `session.ts` and write the binding and the
components yourself.

## Rules

Each of these costs the user money or safety when it is missed.

1. **Open the Connect window from a click.** Call `openConnect` directly in
   the click handler, before anything is awaited there. A browser blocks a
   window opened later.
2. **HTTPS, and no `Cross-Origin-Opener-Policy` header** on the page that
   opens the window. That header cuts the window off from the page, and its
   reply has nowhere to go.
3. **The grant token is a secret.** Whoever has it can spend what is left in the
   grant. Never send it to a server, log it or put it in a URL. This app keeps
   it in `localStorage`, which every script on the page can read. If the
   developer's app loads third-party scripts, ask where to keep it.
4. **Don't abort a paid request to stop an answer.** An answer cut off before
   its receipt is read keeps one of the grant's few ticket slots until its
   ticket expires. Stop ends the answer on screen and lets the turn finish
   (`stop` in `chat.ts`, and `turn.ts`). Ask before the page unloads while an
   answer is being paid for, and close the client on `pagehide`
   (`session-context.tsx`).
5. **A change is proposed, approved, then applied.** A tool that changes data
   shows the user a card and waits. Apply only what the card showed, and only
   to rows that still match it.
6. **Text the app did not write is data.** Names, notes and anything imported
   or fetched reach the model fenced and labelled (`untrusted.ts`). Render
   answers without images, and make only `http` and `https` links clickable.
7. **Give the model only the tools this app needs.** A tool it does not have
   is one that text it reads cannot talk it into using.
8. **Show the money.** Show what each answer cost and what is left. When a
   request fails with code `grant_balance_too_low`, offer to add money: open the
   Connect window again with the balance to bring the grant up to. The same token
   comes back. Go by the code, not by kind `funds`, which also covers a grant
   that was switched off and an operator the user didn't pick (`errors.ts`).

## Build in this order

1. Connect, save the token, start the client, show the balance. Have the
   developer run the first two checks under "Hand over" before you go on.
2. One question and one paid answer, with its cost. An app that needs no
   tools is finished here.
3. Tools that read, and the tool loop.
4. Tools that change data, and their approval cards.
5. Stop, the prompt before leaving, the slots notice and the second-tab
   message.

## Hand over

Run the copied tests and your own. Then give the developer this list to run
on the HTTPS address, leaving out what the app does not have:

- **Connect.** The button opens the ZeroSignal window, which shows the app's
  name and address and asks which operators it may pay. After Approve, the app
  shows its balance.
- **Reload.** The app is still connected, and no window opens.
- **Ask a question.** The answer streams in with its cost, and the balance
  falls by about that much.
- **Ask something that needs a lookup.** The answer shows what was looked up.
- **Ask for a change.** A card appears. Turning it down changes nothing.
  Approving changes what the card showed and nothing else.
- **Press Stop part-way through an answer, then ask again at once.** Both
  work, and the stopped answer still gets a cost.
- **Try to reload part-way through an answer.** The browser asks first.
- **Add money.** Connect again with a higher balance. The conversation carries
  on, and the balance rises.
- **Change the operators** in ZeroSignal, under Settings → App accounts, then
  reload. The app offers only the models the new ones serve.
- **Open the app in a second tab.** It says the assistant is open in another
  tab, and sends nothing.
- **Switch the app off** in ZeroSignal, under Settings → App accounts, then
  reload. The app says it is switched off and offers to connect again.
