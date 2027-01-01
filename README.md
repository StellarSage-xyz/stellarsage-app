# stellarsage-app

[![CI](https://github.com/StellarSage-xyz/stellarsage-app/actions/workflows/ci.yml/badge.svg)](https://github.com/StellarSage-xyz/stellarsage-app/actions/workflows/ci.yml) [![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) ![Network: Stellar testnet](https://img.shields.io/badge/network-Stellar%20testnet-7d00ff) ![Status: v0.2 testnet](https://img.shields.io/badge/status-v0.2%20testnet-orange) [![Issues](https://img.shields.io/github/issues/StellarSage-xyz/stellarsage-app)](https://github.com/StellarSage-xyz/stellarsage-app/issues)

> Everything that talks to the StellarSage backend from outside: the web app for asking and answering, headless demo agents, browser tests, and the product landing page.

Part of **StellarSage**: study answers, checked by people, settled on Stellar. See [Architecture and repositories](#architecture-and-repositories) for how the three repos fit together.

## Contents

- [What is StellarSage?](#what-is-stellarsage)
- [Built on Stellar](#built-on-stellar)
- [How it works](#how-it-works)
- [Architecture and repositories](#architecture-and-repositories)
- [This repository](#this-repository)
- [Getting started](#getting-started)
- [Reference](#reference)
- [Testing](#testing)
- [Roadmap](#roadmap)
- [Security model and known limitations](#security-model-and-known-limitations)
- [Contributing](#contributing)

## What is StellarSage?

StellarSage gives students a **second opinion on a study answer**. You type the question and the answer you came up with, and people who are online say if it's correct. You pay 0.25 USDC, and only if enough of them agree. Otherwise you get all of it back.

**Who it's for:** adult learners, 18 or over, who study on their own or at a university and have nobody to ask right now. Study tools and AI tutors can use the same thing through one HTTP endpoint.

**What it isn't:** the people who answer are not verified teachers, so an answer is a second opinion, not a grade. It is not for children, exams or graded work. Nothing checks age or qualifications yet, which has to be solved before any use in schools.

In the code and the API, the people who answer are called *workers* and the service is called the *oracle*.

**The promise:** every paid question ends in exactly one of two ways:

| Outcome | When | What happens to the 0.25 USDC |
|---|---|---|
| **Resolved** | Enough workers answered and a confident majority agreed | 80% is split evenly across the workers who matched the consensus, and 20% goes to the platform |
| **Refunded** | Too few answers, no clear majority, or the payout failed for any reason | 100% goes back to the payer |

The escrow contract enforces this: each question can be settled only once, and only into one of those two states. The system fails closed: when in doubt, it refunds. Until it's settled, the payment waits in escrow. If the backend disappears, anyone can trigger a full refund to the payer about an hour after the payment.

> **Status: v0.2, Stellar testnet only.** The full loop has run on testnet with scripted workers ([payment](https://stellar.expert/explorer/testnet/tx/72ddb2e13305fe1266bcefe0479a3544e5301b707dc16653b58537083cbe2260), [payout](https://stellar.expert/explorer/testnet/tx/d1714bf3935bdbc7de5aba3641dd24c4be71cdc63f67397ad572ebc33de97231), [refund](https://stellar.expert/explorer/testnet/tx/e187b7269ed4b935bbfafbb8e6dfdb0e5d2892f65de6779a8d258bbd9707fbe9)). The contract has **not been audited**, and several items on the [roadmap](#roadmap) must land before mainnet. Don't use it with real funds.

### Run it with one command

```bash
git clone https://github.com/StellarSage-xyz/stellarsage-app && cd stellarsage-app
npm run demo             # Node.js 22.13 or later; no keys, wallet or settings needed
```

It makes throwaway testnet accounts, deploys a fresh copy of the live v0.2 contract, starts the backend and three simulated workers, and then has a student account holding no XLM pay for two questions. In one, people check the student's answer and are paid; the other is refunded because nobody agreed, and it prints the explorer link of every step. Then it stays up, so you can ask and answer in the web app yourself.

**What is simulated:** the three workers are scripts, not people, and the money is a test token called USDC that the demo issues itself. Without an `ANTHROPIC_API_KEY`, answers are compared by exact match instead of by Claude. The contract, the payments and the settlements are real testnet transactions.

### Let an AI tutor ask a person

When a tutoring assistant isn't sure an answer is right, it can ask people instead of guessing. `demo-agent/mcp-server.js` is an [MCP](https://modelcontextprotocol.io) server with two tools. `ask_human` pays 0.25 USDC and returns what people agreed on; `get_answer` picks up a question that took longer than a minute. For Claude Code, after `npm install` in `demo-agent`:

```bash
claude mcp add stellarsage -e BACKEND_URL=http://localhost:4000 -e AGENT_SECRET=S... -- node /path/to/stellarsage-app/demo-agent/mcp-server.js
```

`AGENT_SECRET` is a testnet key that holds USDC and needs no XLM; use one made for this and nothing else. The agent can't overspend: the server refuses a price above 0.25 USDC, and stops after `AGENT_MAX_QUESTIONS` paid questions (4 by default) until it is restarted.

### Verify it in 2 minutes

- **Landing page:** [https://stellarsage-xyz.github.io/stellarsage-app/](https://stellarsage-xyz.github.io/stellarsage-app/)
- **Escrow contract on testnet (v0.2):** [`CAVC…23IW` on stellar.expert](https://stellar.expert/explorer/testnet/contract/CAVCIOGZD4CXIGLPFDFX33IRYYEMM73OZY4AGV2EB3THJGQCI6X623IW)
- **A payment by an asker who paid no network fee** (0.25 USDC into escrow, fee-bumped by the platform): [72ddb2e1…](https://stellar.expert/explorer/testnet/tx/72ddb2e13305fe1266bcefe0479a3544e5301b707dc16653b58537083cbe2260)
- **Its payout** (split between three matching workers and the platform): [d1714bf3…](https://stellar.expert/explorer/testnet/tx/d1714bf3935bdbc7de5aba3641dd24c4be71cdc63f67397ad572ebc33de97231)
- **A refunded question** (the payer got 100% back): [e187b726…](https://stellar.expert/explorer/testnet/tx/e187b7269ed4b935bbfafbb8e6dfdb0e5d2892f65de6779a8d258bbd9707fbe9)
- **CI on every PR:** [contract](https://github.com/StellarSage-xyz/stellarsage-contract/actions/workflows/ci.yml) · [backend](https://github.com/StellarSage-xyz/stellarsage-backend/actions/workflows/ci.yml) · [app](https://github.com/StellarSage-xyz/stellarsage-app/actions/workflows/ci.yml)

These transactions ran on [a second deployment of the same v0.2 code](https://stellar.expert/explorer/testnet/contract/CA7POEUNIMJGJ6FFKTMRYGWLKETAOLEUEYAY7Y2TJC25XCNTWCGH33NO) (wasm hash `65695bb1…0887` on both), with scripted workers and a test token standing in for USDC. To run the app locally, see [Getting started](#getting-started).

## Built on Stellar

| Stellar feature | Used in | What it does here |
|---|---|---|
| **Soroban smart contract** (Rust, `soroban-sdk` 23) | contract | Holds each question's USDC in escrow and settles it exactly once: resolve or refund |
| **USDC through the Stellar Asset Contract** (SEP-41 token interface) | contract, backend | Payments, payouts and refunds are SAC `transfer` calls on Circle's testnet USDC |
| **Stellar RPC** (`simulateTransaction`, `prepareTransaction`, `sendTransaction`, `getTransaction`) | backend, demo-agent | Builds, simulates and submits every contract call |
| **Sponsored reserves** (CAP-33) | backend | The platform pays the XLM reserve for a new worker's account and USDC trustline |
| **Fee-bump transactions** (CAP-15) | backend | The platform pays the network fee, so an asker can pay with zero XLM |
| **Horizon** | backend | Loads accounts and submits the classic onboarding transaction |
| **Stellar Wallets Kit** 2.8 | app | Multi-wallet connect and signing (Varial, formerly Freighter; xBull, Albedo, LOBSTR and others) |
| **`@stellar/stellar-sdk`** 17 and **stellar CLI** 27 | all | Transaction building and XDR; contract build, optimisation and deploy |

## How it works

StellarSage has three kinds of user.

### 1. Asker: pays for an answer

1. **Ask.** Type the question at `/ask`, or `POST /oracle {"question": "...", "payer": "G..."}` (optionally with 2 to 6 `options`). The reply is **`402 Payment Required`** with a `questionId`, an `accessToken`, the price (0.25 USDC) and the escrow contract to pay.
2. **Pay.** Sign `submit(payer, questionId, 2500000)` on the escrow contract, which locks 0.25 USDC. No XLM? Send the signed call to `POST /sponsor/pay` and the platform pays the network fee.
3. **Get the answer.** Repeat `POST /oracle` with `X-Question-Id` and `Authorization: Bearer <accessToken>`. It waits for the result, or returns at once with `Prefer: respond-async` so you can poll `GET /oracle/:id`. The question ends as `resolved` with the answer and payout transaction, or `refunded` with the reason and refund transaction.

### 2. Worker: answers and gets paid

1. **Connect** a Stellar wallet (Varial, LOBSTR, xBull, Albedo, Hana…) at `/work`, or make a test wallet in the browser, and sign in by signing a login challenge.
2. **Onboard for free.** The platform sponsors the account and the USDC trustline, so the worker needs **0 XLM**.
3. **Go online.** Questions arrive in real time over Server-Sent Events, with a countdown.
4. **Answer.** If the answer matches the consensus, the worker's share arrives in their wallet in the same transaction that settles the question. `/work` shows what they earned.

### 3. Operator: runs the platform

Deploys the escrow contract, holds its admin key in the backend, and runs the backend. The admin key is the only key that can settle (`resolve` or `refund`). It can never move a payer's money anywhere except to the matching workers or back to the payer.

### One paid question, end to end

```mermaid
sequenceDiagram
    autonumber
    participant A as Asker
    participant B as Backend
    participant C as Escrow contract
    participant W as Workers
    participant L as Claude
    A->>B: POST /oracle {question, payer}
    B-->>A: 402 {questionId, accessToken, price, contractId}
    A->>C: submit(payer, questionId, 0.25 USDC)
    Note over C: USDC locked, status Pending
    A->>B: POST /oracle + X-Question-Id, Bearer accessToken
    B->>C: get_question (read-only check)
    B->>W: SSE "question" to every online worker
    W->>B: POST /app/answer (until quorum or timeout)
    B->>L: reconcile answers (exact-match vote if unavailable)
    alt confident consensus
        B->>C: resolve(payer, questionId, matching workers)
        C-->>W: share each, fee + dust to platform
    else anything else
        B->>C: refund(payer, questionId)
        C-->>A: full 0.25 USDC back
    end
    B-->>A: 200 {status, answer or reason, tx hash}
```

## Architecture and repositories

StellarSage is split into three repositories, one per component. They're deployed and versioned separately, and they talk to each other only through the interfaces shown below.

| Repository | Role |
|---|---|
| [`stellarsage-contract`](https://github.com/StellarSage-xyz/stellarsage-contract) | Soroban escrow contract |
| [`stellarsage-backend`](https://github.com/StellarSage-xyz/stellarsage-backend) | Oracle service and API |
| [`stellarsage-app`](https://github.com/StellarSage-xyz/stellarsage-app) | Web app, demo agents, browser tests, landing page **← you are here** |

```mermaid
flowchart LR
    subgraph app["stellarsage-app"]
        UI["Web app<br/>/ask · /work"]
        DEMO["Demo agents<br/>ask · worker-sim · sponsored-demo"]
        LAND["Landing page"]
    end
    subgraph backend["stellarsage-backend"]
        API["Express API<br/>402 · SSE · sponsorship"]
        REC["Reconciliation<br/>Claude + exact-match fallback"]
    end
    subgraph contract["stellarsage-contract"]
        ESC["oracle-escrow<br/>(Soroban)"]
    end
    USDC[("USDC<br/>Stellar Asset Contract")]
    UI -- "HTTP + SSE" --> API
    DEMO -- "HTTP" --> API
    DEMO -- "signs submit()" --> ESC
    API --> REC
    API -- "admin-signed resolve / refund<br/>read-only get_question" --> ESC
    ESC -- "transfer" --> USDC
```

**How they connect:**

- **app → backend:** the web app and the demo agents use the backend's HTTP API (`/config`, `/auth/*`, `/oracle`, `/sponsor/*`, `/app/*`, `/me/questions`). They don't hold any platform secrets.
- **backend → contract:** the backend is the **only** caller of `resolve` and `refund`, signing with the contract's admin key. It reads payment state through a free, read-only `get_question` simulation.
- **payers → contract:** payers sign `submit` themselves, so the backend never holds payer or worker keys.
- **Shared settings:** the contract ID (`ORACLE_CONTRACT_ID` in the backend) and the USDC asset (code, issuer and asset contract ID) must match across all three repos.

**Live on testnet (v0.2):** contract [`CAVCIOGZD4CXIGLPFDFX33IRYYEMM73OZY4AGV2EB3THJGQCI6X623IW`](https://stellar.expert/explorer/testnet/contract/CAVCIOGZD4CXIGLPFDFX33IRYYEMM73OZY4AGV2EB3THJGQCI6X623IW) · USDC asset contract `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (Circle testnet issuer `GBBD47…FLA5`).

### Economics

| | Stroops (7 decimals) | USDC |
|---|---|---|
| Price per question | 2,500,000 | 0.25 |
| Platform fee (20%) | 500,000 | 0.05 |
| Worker pool (80%) | 2,000,000 | 0.20 |
| Each of 3 matching workers | 666,666 | 0.0666666 |
| Rounding dust (to platform) | 2 | 0.0000002 |

All the maths is done in integers inside the contract. Rounding dust always goes to the platform and is never lost.

## This repository

```
stellarsage-app/
├── app/                    # The web app (Vite, vanilla JS, no framework)
│   ├── index.html          # /       landing page
│   ├── ask.html            # /ask    ask, pay, follow the question, history
│   ├── work.html           # /work   go online, answer, earnings
│   ├── about.html          # /about  testnet status, stored data, limits
│   ├── partials/           # shared head, header and footer
│   ├── src/lib/stellar.js  # builds submit() and checks every transaction before it is signed
│   ├── src/lib/question.js # follows a paid question through reloads and dropped connections
│   ├── src/lib/gate.js     # connect → sign in → set up, shared by /ask and /work
│   ├── src/lib/stream.js   # Server-Sent Events over fetch, with reconnect
│   └── test/               # unit tests, no network
├── demo-agent/             # Headless scripts that use the real protocol
│   ├── ask.js              # scripted asker: 402 → pay on-chain → poll for the answer
│   ├── worker-sim.js       # scripted workers: log in, go online, answer, reconnect
│   ├── sponsored-demo.js   # proof: brand-new keypair, 0 XLM, onboard → pay → settle
│   └── mcp-server.js       # ask_human: lets an AI agent pay for an answer, with a spending limit
├── demo/                   # `npm run demo`: the whole product on testnet with throwaway keys
├── e2e/                    # Browser tests, and stub.mjs, an in-memory backend to run them against
└── landing/index.html      # landing page for GitHub Pages, which has no backend (static, single file)
```

## Getting started

**Prerequisites:** Node.js 22 or later.

### Web app

To click around without a backend or a network, build the app and start the stub. It serves everything on one port and moves no money:

```bash
cd app && npm install && npm run build
cd ../e2e && npm install && node stub.mjs 4000     # http://localhost:4000
```

With a running [stellarsage-backend](https://github.com/StellarSage-xyz/stellarsage-backend):

```bash
cd app
npm install
npm run dev              # talks to http://localhost:4000; the backend must list the dev origin in CORS_ORIGINS
npm run build            # → dist/, served by the backend via APP_DIST
```

A production build talks to **the origin it is served from**, so it needs no settings. To use a backend elsewhere, set `VITE_BACKEND_URL` in the shell when you run `npm run dev` or `npm run build`. It is not read from `.env` files, so a leftover development setting can't end up in a deployed build.

No wallet extension? Choose **Use a test wallet**. It makes a key in your browser, for testnet only, and you can export the key from the account menu.

### Demo agents

```bash
cd demo-agent
npm install
cp .env.example .env     # DEMO_PAYER_SECRET: testnet key with a USDC trustline and balance
node worker-sim.js "Paris" --count 3          # generated keys, onboarded for free; Ctrl-C stops them
node ask.js "What is the capital of France?"  # prints the payout or refund tx
node ask.js "Is Paris in France?" Yes No      # with choices
node sponsored-demo.js                        # needs FUNDING_PAYER_SECRET
```

Each generated worker uses one of the backend's sponsored onboardings, which are limited per IP address and per day. Set `WORKER_SECRET` to reuse keys.

### Landing page

```bash
npx serve landing        # static: no build step
```

## Reference

### Web app flow

| Step | What the app does | Backend / network call |
|---|---|---|
| Connect | Opens the wallet picker, or makes a test wallet. Remembered across reloads | none |
| Sign in | Checks the challenge can't move funds, then the wallet signs it | `GET /auth/challenge` → sign → `POST /auth/token` |
| Set up (if needed) | Checks and signs a sponsored account + USDC trustline transaction | `POST /sponsor/onboard/build` → sign → `POST /sponsor/onboard/submit` |
| Ask | Shows the price and how many people are online | `POST /oracle` → 402 |
| Pay | Builds `submit()`, checks contract, payer, ID, amount and authorization, signs | Stellar RPC, `POST /sponsor/pay` |
| Wait | Follows the question; the signed payment is kept in the browser until it ends | `POST /oracle`, then `GET /oracle/:id` |
| Go online | Reconnects with backoff; stops when another tab takes over | `GET /app/events` (fetch streaming) |
| Answer | Buttons for choices, a text field otherwise, with a countdown | `POST /app/answer`, `GET /app/me` |

The session token is kept in `sessionStorage` and sent only in the `Authorization` header. The wallets kit and `stellar-sdk` load on demand: every page starts with under 20 KB of gzipped JavaScript.

### Configuration

| Package | Variable | Default | Meaning |
|---|---|---|---|
| app | `VITE_BACKEND_URL` | page origin; `http://localhost:4000` in `npm run dev` | Backend address, read from the shell at build time. Everything else comes from `GET /config` |
| demo-agent | `BACKEND_URL` | `http://localhost:4000` | Backend to use |
| demo-agent | `DEMO_PAYER_SECRET` | (required by ask.js) | Funded testnet key standing in for a browser wallet |
| demo-agent | `WORKER_SECRET` | generated keys | Comma-separated worker keys for worker-sim.js |
| demo-agent | `FUNDING_PAYER_SECRET` | (required by sponsored-demo.js) | USDC holder that funds the fresh zero-XLM keypair |

Never commit a real `.env`. It is git-ignored.

## Testing

```bash
cd app && npm install && npm test && npm run build && node size-check.js
cd ../demo-agent && npm install && npm test
cd ../e2e && npm install && npm test
```

- **Unit tests** (`app/test`) cover which transactions the app refuses to sign, how a paid question is followed through failures, the event stream and amounts.
- **Browser tests** (`e2e/app.test.mjs`) run the built app in headless Chrome under the backend's Content-Security-Policy: asking with an answer and with a refund, reloads and lost connections during payment, answering, a second tab taking over, a frozen trustline, the wallet picker, and an axe check of each screen at 375 and 1280 px. Each test has its own in-memory stub backend, so nothing touches the network.
- **Agent tool tests** (`demo-agent/test`) cover the spending limit, price check, lost payment replies and the MCP protocol.
- `SHOTS=/some/folder npm test` also saves a screenshot of every screen.

To run the same tests against a real backend on testnet, one at a time:

```bash
BASE_URL=http://localhost:4000 PAYER_SECRET=S... npm test
```

`WORKER_SECRETS` (three comma-separated testnet keys) is optional and saves new sponsored accounts. `PAYER_SECRET` is a testnet key with at least 0.75 USDC. This creates sponsored accounts and spends the payer's USDC. Tests that need control over the backend are skipped, and no other workers should be online.

**Not covered:** signing with real wallet extensions, wallet in-app browsers on phones, and VoiceOver.

## Roadmap

Each item links to its tracking issue. Work moves top to bottom: nothing goes to mainnet before Milestone 1 is done.

### ✅ Milestone 0: Testnet v0.1 (done)
- [x] Escrow contract: `submit / resolve / refund / get_question`, 12 unit tests, deployed to testnet
- [x] Backend: 402 flow, live worker dispatch, Claude reconciliation with a deterministic fallback, fail-closed settlement
- [x] Sponsored onboarding and fee-bumped payments (payers and workers need 0 XLM), with protections against abuse
- [x] Worker app with multi-wallet connect, demo agents, and a headless wallet-connect check
- [x] End-to-end proof on testnet: resolved, refunded, and zero-XLM paths
- [x] Split into three repositories; landing page

### 🔒 Milestone 1: Safety hardening (next, blocks everything else)
- [ ] Extend the contract's instance TTL so it can't expire: [contract#1](https://github.com/StellarSage-xyz/stellarsage-contract/issues/1)
- [ ] Stop question-ID squatting: minimum price on-chain [contract#2](https://github.com/StellarSage-xyz/stellarsage-contract/issues/2) and unguessable IDs [backend#1](https://github.com/StellarSage-xyz/stellarsage-backend/issues/1)
- [ ] Let payers reclaim their payment after a timeout if the backend disappears: [contract#3](https://github.com/StellarSage-xyz/stellarsage-contract/issues/3)
- [ ] Persist pending questions and refund orphaned payments after a restart: [backend#2](https://github.com/StellarSage-xyz/stellarsage-backend/issues/2)
- [ ] Authenticate workers with a signed challenge: [backend#3](https://github.com/StellarSage-xyz/stellarsage-backend/issues/3), and fix the two-tab loop [app#1](https://github.com/StellarSage-xyz/stellarsage-app/issues/1)
- [ ] Rate-limit `/oracle` and the sponsor routes: [backend#4](https://github.com/StellarSage-xyz/stellarsage-backend/issues/4)
- [ ] Unit-test every fail-closed branch: [backend#8](https://github.com/StellarSage-xyz/stellarsage-backend/issues/8)

### ⚙️ Milestone 2: Reliability and developer experience
- [ ] Contract: reject duplicate workers [contract#4](https://github.com/StellarSage-xyz/stellarsage-contract/issues/4), cap workers [contract#5](https://github.com/StellarSage-xyz/stellarsage-contract/issues/5), emit events [contract#6](https://github.com/StellarSage-xyz/stellarsage-contract/issues/6), payout property tests [contract#9](https://github.com/StellarSage-xyz/stellarsage-contract/issues/9)
- [ ] Backend: only fee-bump issued questions [backend#5](https://github.com/StellarSage-xyz/stellarsage-backend/issues/5), require payable workers [backend#6](https://github.com/StellarSage-xyz/stellarsage-backend/issues/6), result recovery via `GET /oracle/:id` [backend#7](https://github.com/StellarSage-xyz/stellarsage-backend/issues/7), golden-set evaluation for reconciliation [backend#9](https://github.com/StellarSage-xyz/stellarsage-backend/issues/9)
- [x] App: default the backend URL to the page's own origin [app#5](https://github.com/StellarSage-xyz/stellarsage-app/issues/5), browser test of the full worker flow [app#6](https://github.com/StellarSage-xyz/stellarsage-app/issues/6), worker-sim reconnects [app#8](https://github.com/StellarSage-xyz/stellarsage-app/issues/8)
- [ ] CI in every repo: [contract#10](https://github.com/StellarSage-xyz/stellarsage-contract/issues/10) · [backend#10](https://github.com/StellarSage-xyz/stellarsage-backend/issues/10) · [app#10](https://github.com/StellarSage-xyz/stellarsage-app/issues/10)

### 💸 Milestone 3: Worker experience
- [x] Earnings and payout history in the app: [app#2](https://github.com/StellarSage-xyz/stellarsage-app/issues/2)
- [x] Load the wallet kit only when Connect is clicked (smaller bundle): [app#3](https://github.com/StellarSage-xyz/stellarsage-app/issues/3)
- [ ] Mobile and in-wallet-browser support: [app#4](https://github.com/StellarSage-xyz/stellarsage-app/issues/4)
- [ ] Accessibility pass: [app#7](https://github.com/StellarSage-xyz/stellarsage-app/issues/7)
- [x] Remember the connected wallet: [app#9](https://github.com/StellarSage-xyz/stellarsage-app/issues/9)
- [ ] Host the worker app, backend and landing page (no issue yet)

### 🌐 Milestone 4: Mainnet
- [ ] Two-step admin key rotation: [contract#7](https://github.com/StellarSage-xyz/stellarsage-contract/issues/7)
- [ ] Decide on upgradability: [contract#8](https://github.com/StellarSage-xyz/stellarsage-contract/issues/8)
- [ ] Keep the admin key in a KMS or HSM, not in an env file (no issue yet)
- [ ] Independent security audit of the contract and the settlement path (no issue yet)
- [ ] Switch to mainnet: network passphrase, RPC and Horizon URLs, real USDC asset contract (no issue yet)

## Security model and known limitations

| Who | Holds | Can do |
|---|---|---|
| Payer | Their own Stellar key | Sign `submit`. Gets a full refund unless a confident consensus is reached |
| Worker | Their own Stellar key | Answer questions. Is paid by the contract and never signs a payout |
| Backend / platform | The contract's admin key | Call `resolve` and `refund`. Pays sponsored fees and reserves |
| Contract | The escrowed USDC | The only place funds sit between payment and settlement |

**Known limitations of the app in v0.2:**
- One person can still answer from several wallets.
- A test wallet's secret key is stored unencrypted in the browser. It is for testnet only.
- The app trusts the contract ID, USDC asset and network addresses it gets from `GET /config`. It refuses any network other than testnet.
- HOT Wallet doesn't report testnet support. If it signs for another network, the app rejects the signature and says so.
- `npm audit` reports 14 low-severity findings, all from `elliptic` through HOT Wallet's SDK. There is no fixed version. The high and moderate ones are resolved with `overrides` in `app/package.json`.

Found a vulnerability? See [SECURITY.md](SECURITY.md). Please don't open a public issue.

## Contributing

Issues and pull requests are welcome. Start with the [roadmap](#roadmap) and the [open issues](https://github.com/StellarSage-xyz/stellarsage-app/issues), and read [CONTRIBUTING.md](CONTRIBUTING.md). Cross-repo changes (for example a new contract method the backend calls) need a linked PR in each repo they touch.

## License

[Apache-2.0](LICENSE)
