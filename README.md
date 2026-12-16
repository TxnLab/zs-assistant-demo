# zs-assistant-demo

**Spending** is a small personal-spending app with an AI assistant built in.
The assistant reads the app's data through tools, changes it only when the
user approves, and pays for each answer from an account the user funded for
this app through [ZeroSignal Connect](https://docs.zerosignal.ai/building-apps/connect).
It is a static page: no server, no API key, no sign-up of its own.

Try it: <https://zs-assistant-demo.vercel.app>

It is an example of adding an assistant to an app you already have. For the
smallest possible integration (connect, build a client, send one message),
read the [Connect guide](https://docs.zerosignal.ai/building-apps/connect) first.

Adding Connect to your own app, or having a coding agent do it? Start with
[`INTEGRATING.md`](./INTEGRATING.md): what to read, what to copy from here,
and what to test by hand.

## What it shows

| Pattern                                | Where                                                         |
| -------------------------------------- | ------------------------------------------------------------- |
| Instructions for the model             | `src/assistant/system-prompt.ts`                              |
| The app's own data, as context         | `src/assistant/context.ts`                                    |
| Tools the browser runs                 | `src/assistant/tools.ts`, `src/assistant/tool-args.ts`        |
| Tools that change data, after approval | `set_category` and `set_budget` in `tools.ts`, `approvals.ts` |
| Fencing other people's text            | `src/assistant/untrusted.ts`                                  |
| One paid answer                        | `src/zs/turn.ts`                                              |
| The tool loop                          | `src/zs/tool-loop.ts`                                         |
| Pacing to the account's ticket slots   | `src/zs/slots.ts`                                             |
| Web search and citations               | `web` in `src/zs/turn.ts`, `src/zs/citations.ts`              |
| Which models, and which nodes          | `src/zs/models.ts`                                            |
| Connect, the client and a spend cap    | `src/zs/client.ts`                                            |
| Errors as a line for the user          | `src/zs/errors.ts`                                            |

`src/zs/` knows nothing about spending and imports no React: it is the part to
lift into your own app. `src/zs/client.ts` reads `import.meta.env` (Vite) for
the network and the popup's address; outside Vite, replace those two reads with
your own configuration. `src/assistant/` is this app's half: what the model is
told and what it may do. `src/data/` is the app's data and `src/ui/` its
interface.

## How an answer is made

1. The user asks a question. The app builds a system message: the rules, then
   a summary of the month on screen (`contextPack`), built at that moment.
2. `askWithTools` sends it to a node as one paid turn over `/v1/responses`,
   with the five tools described.
3. If the model calls tools, the browser runs them against the app's data and
   sends the results back as another paid turn. This repeats for at most six
   rounds; the round after that must answer.
4. A tool that changes data shows the user an approval card and waits. Nothing
   changes until they approve, and only what the card showed is applied.
5. The answer streams in. Under it the app shows what was looked up and what
   the whole answer cost, summed over every turn.

## Run it

```bash
pnpm install
pnpm dev        # http://localhost:5176
```

The page and its sample data work from `localhost`. Connecting does not:
ZeroSignal refuses a local origin on mainnet, because every app run on that
port would share one funded account. To test a real connect, serve the app
over HTTPS: deploy it, or open a tunnel to your machine.

**The account belongs to the origin.** Each origin gets its own account, so a
new preview URL for every deployment means a new account to fund every time.
Test on one stable address.

**The money is real.** On mainnet the account holds USDC. A typical answer
costs a fraction of a cent; the app starts the account at $0.50.

Settings, all optional (`.env.example`):

| Variable              | Default                         | For                              |
| --------------------- | ------------------------------- | -------------------------------- |
| `VITE_ZS_NETWORK`     | `mainnet`                       | The network the app pays on      |
| `VITE_ZS_CONNECT_URL` | `https://zerosignal.ai/connect` | Pointing at a preview of Connect |

## Things worth copying

**Every turn is paid, so bound it.** Each turn sets money aside for the
longest answer it could be. The app asks for a small output limit (2,000
tokens, 8,000 for a model that reasons), caps what one ticket may set aside
at $0.25, and refuses a node priced well above the model's cheapest.

**An app account has a few ticket slots** (`CONNECT_TICKET_SLOTS` in the SDK). A turn holds one from the moment it
pays until its payment settles, a few seconds after the answer ends. An answer
with lookups is several turns in quick succession, so before each turn
`slots.ts` reads how many tickets the account has open on chain, and how many
its pool backs, and waits for a free one.

**A cut-off answer costs a slot, so don't cut one off.** When a paid answer
ends before the app has checked its receipt (its stream was aborted, or the
page was reloaded), the node's charge stands alone and the ticket keeps its
slot until it expires, which the node sets (five minutes by default, longer
where an operator chose so).
So Stop ends the answer on screen but lets the turn already paid for finish
in the background, which costs the rest of one turn. The page asks before it
closes while an answer is being paid for. When every slot is held, the app
says so and until about when.

**One tab at a time.** Two clients on one account would share those slots and
one ticket journal. The app holds a Web Lock per account and tells a second
tab the assistant is open elsewhere.

**Other people's text is data.** Merchant names and memos come from card
statements, so they reach the model inside `<<<` `>>>` and the instructions
say what that means. The sample data includes one memo that tries to give the
assistant orders, so you can watch it be ignored.

**The model can search the web, but not read a page.** The node has a page
read too, which it limits to addresses the user gave or a search returned. This
app doesn't need it: its question is who is behind `SQ *…`, which search
answers. A tool the model is not given is one that text it reads, in a memo or
a search result, cannot talk it into using. Search is offered only while the
user has it switched on.

**Answers are rendered without images, and only web links are links.** An
image loads the moment it is rendered, which is the same leak by another
route.

**Changes go through an approval card.** The write tools build a proposal,
wait for the user, then apply only the rows that still match what the card
showed.

**Paid nodes only.** The network gives each payer a small daily allowance of
free answers, and running out ends a turn even when a paid node could have
taken it. An app that pays its own way keeps off free-serving nodes
(`admitsNode`).

## Checks

```bash
pnpm run check   # typecheck, lint, format, tests, build
```

## License

Apache-2.0. See [`LICENSE`](./LICENSE).
