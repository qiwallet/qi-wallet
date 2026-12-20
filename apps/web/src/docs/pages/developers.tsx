import type { DocPage } from "../types";
import { Code, KeyIdea, Table } from "../ui";

const VAULT = "0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6";
const VAULT_TESTNET = "0x8fEF00A27736528381F22C27BA4336E7872763C9";
/** The reference verifier has the same address on both chains. */
const VERIFIER = "0x65af858d458f0ddD3191473930570205fA8c065F";
const EXPLORER = "https://robinhoodchain.blockscout.com/address/";
const EXPLORER_TESTNET = "https://explorer.testnet.chain.robinhood.com/address/";

const contractLink = (base: string, address: string) => (
  <a className="doc-link" href={base + address} target="_blank" rel="noopener noreferrer">
    <code style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>{address}</code>
  </a>
);

const api: DocPage = {
  slug: "api",
  title: "API reference",
  lead: "Every read the app makes goes through one API on the same origin. Requests and responses are JSON, inputs are validated strictly and errors come back as stable codes.",
  keywords: "api endpoints rest http json reference developers rate limit errors",
  sections: [
    {
      h: "Conventions",
      body: (
        <ul>
          <li>Base URL: <code>https://qiwallet.tech/api</code>. Requests to <code>www.qiwallet.tech</code> are redirected there.</li>
          <li>Amounts are decimal strings of base units: wei for ETH, the token's smallest unit for tokens.</li>
          <li>Addresses are accepted in any case and returned checksummed.</li>
          <li>Errors look like <code>{"{ \"error\": { \"code\": \"error_not_found\", \"params\": {} } }"}</code>, with 400 for invalid input.</li>
          <li>JSON responses are never cached by the browser; only logo images are. Request logs keep only the route template, never addresses, hashes or query strings.</li>
        </ul>
      ),
    },
    {
      h: "Protection",
      body: (
        <Table
          head={["Method", "Path", "Response"]}
          rows={[
            ["POST", <code>/api/decode</code>, "Shield verdict with summary, rule codes and next step"],
            ["GET", <code>/api/token/:address</code>, "Quantum Check verdict with every check result; add ?fresh=1 for a new scan"],
            ["GET", <code>/api/radar/:address</code>, "Quantum Radar report with the three scores and findings"],
          ]}
        />
      ),
    },
    {
      h: "Trade",
      body: (
        <>
          <Table
            head={["Method", "Path", "Response"]}
            rows={[
              ["GET", <code>/api/launchpad/tokens</code>, <><code>sort</code> new, top or movers, plus <code>q</code>, <code>limit</code>, <code>offset</code>. Every launch of launchpad V1, V2 and V3 with price, market value, liquidity, 1-hour change, <code>stage</code> and <code>tradable</code></>],
              ["GET", <code>/api/launchpad/token/:address</code>, "The same plus description, links, pool key (null while on a curve or outside a v4 pool), supply and decimals"],
              ["GET", <code>/api/launchpad/token/:address/candles</code>, <><code>tf</code> 5m, 1h or 1d. <code>candles</code> of <code>t</code>, <code>o</code>, <code>h</code>, <code>l</code>, <code>c</code> in ETH per token and <code>v</code> in ETH</>],
              ["GET", <code>/api/launchpad/logo/:address</code>, "The token's logo image, fetched and cached by the API, or 404 when there is none"],
              ["GET", <code>/api/launchpad/quote</code>, <><code>amountIn</code>, <code>amountOut</code>, <code>minAmountOut</code>, <code>feeBps</code>, <code>priceImpactBps</code></>],
              ["GET", <code>/api/launchpad/swap</code>, <>Ordered <code>steps</code> to send from the recipient, plus amounts and a 600-second deadline</>],
            ]}
          />
          <Code label="quote">{`GET /api/launchpad/quote?token=0x…&side=buy&amount=1000000000000000&slippageBps=100

{
  "amountIn":       "1000000000000000",
  "amountOut":      "48210945512318840000000",
  "minAmountOut":   "47728836057195651600000",
  "feeBps": 400,
  "priceImpactBps": 6
}`}</Code>
          <p>
            A sell adds approval steps only when the current allowance is short, and each approval is for the exact amount,
            never unlimited, so the API itself follows the Shield's rules.
          </p>
        </>
      ),
    },
    {
      h: "Wallet and moves",
      body: (
        <Table
          head={["Method", "Path", "Response"]}
          rows={[
            ["GET", <code>/api/wallet/:address/balances</code>, <>ETH plus every non-zero token balance with its value in ETH</>],
            ["GET", <code>/api/wallet/:address/balance/:token</code>, <>One token's <code>balance</code> and <code>decimals</code>, read straight from the token</>],
            ["GET", <code>/api/tx/:hash</code>, <><code>status</code> unknown, pending, success or reverted, with block and gas used</>],
            ["POST", <code>/api/bridge/quote</code>, <><code>requestId</code>, <code>steps</code>, <code>amountOut</code>, <code>feeWei</code>, <code>etaSeconds</code></>],
            ["GET", <code>/api/bridge/status/:requestId</code>, <><code>status</code> plus <code>originTx</code> and <code>destinationTx</code></>],
          ]}
        />
      ),
    },
    {
      h: "Live and events",
      body: (
        <Table
          head={["Method", "Path", "Response"]}
          rows={[
            ["GET", <code>/api/live</code>, "The 24 newest classified events and running totals of signers and smart-account operations"],
            ["GET", <code>/api/price/eth</code>, <><code>ethUsd</code> from the deepest ETH and USDG pool on chain 4663, and the reading time <code>at</code></>],
            ["GET", <code>/api/referral/:address</code>, <>Invite <code>code</code> (null until registered), <code>invited</code>, <code>rank</code>, <code>total</code></>],
            ["POST", <code>/api/referral/register</code>, "Creates the address's invite code if it has none"],
            ["GET", <code>/api/referral/leaderboard</code>, "The top 20 invite codes"],
            ["POST", <code>/api/referral/claim</code>, "Claims an invite with a signed message from the claiming address"],
            ["GET", <code>/api/campaign</code>, <>Quantum Rewards allocation, current <code>round</code>, <code>rules</code>, <code>totals</code> and the top 20</>],
            ["GET", <code>/api/campaign/:address</code>, <>Volume, <code>rank</code>, <code>sharePct</code> and <code>estimatedReward</code> in the current round</>],
            ["POST", <code>/api/campaign/record</code>, "Reports a trade hash or bridge request id for on-chain verification"],
            ["GET", <code>/api/health</code>, "Service health and index progress"],
          ]}
        />
      ),
    },
    {
      h: "Decode example",
      body: (
        <>
          <Code label="request">{`POST /api/decode
{
  "kind": "transaction",
  "payload": { "to": "0x…", "data": "0x095ea7b3…", "value": "0" },
  "context": { "chainId": 4663, "mode": "strict" }
}`}</Code>
          <Code label="response">{`{
  "summary":  { "code": "intent_erc20_approve_unlimited" },
  "verdict":  "blocked",
  "reasons":  [{ "code": "rule_unlimited_approval" }],
  "nextStep": { "code": "next_approve_exact" }
}`}</Code>
        </>
      ),
    },
    {
      h: "Rate limits",
      body: (
        <>
          <Table
            head={["Route", "Requests per minute"]}
            rows={[
              [<code>GET /api/radar/:address</code>, "30"],
              [<code>GET /api/token/:address</code>, "30"],
              [<code>POST /api/decode</code>, "120"],
              [<><code>GET /api/launchpad/tokens</code>, <code>/token/:address</code> and <code>/token/:address/candles</code></>, "120"],
              [<code>GET /api/launchpad/logo/:address</code>, "600"],
              [<code>GET /api/launchpad/quote</code>, "60"],
              [<code>GET /api/launchpad/swap</code>, "30"],
              [<code>GET /api/live</code>, "60"],
              [<code>GET /api/price/eth</code>, "120"],
              [<><code>GET /api/wallet/:address/balances</code> and <code>/wallet/:address/balance/:token</code></>, "30"],
              [<code>GET /api/tx/:hash</code>, "120"],
              [<code>POST /api/bridge/quote</code>, "20"],
              [<code>GET /api/bridge/status/:requestId</code>, "60"],
              [<><code>GET /api/referral/:address</code> and <code>/referral/leaderboard</code></>, "30"],
              [<><code>POST /api/referral/register</code> and <code>/referral/claim</code></>, "10"],
              [<><code>GET /api/campaign</code> and <code>/campaign/:address</code></>, "60"],
              [<code>POST /api/campaign/record</code>, "20"],
              [<code>GET /api/health</code>, "Not limited"],
            ]}
          />
          <p>
            Limits count per client address and per route, in one-minute windows. Going over returns 429 with{" "}
            <code>error_rate_limited</code>.
          </p>
        </>
      ),
    },
    {
      h: "Privacy by design",
      body: (
        <KeyIdea title="Stored by digest, never by address">
          Quantum Invite keeps codes and claims as digests, never as plain addresses, so the stored data cannot be read back
          into a list of users. Address checks need no account, no connection and no signature.
        </KeyIdea>
      ),
    },
  ],
};

const specifications: DocPage = {
  slug: "specifications",
  title: "Specifications",
  lead: "Every number in one place.",
  keywords: "numbers sizes gas constants parameters specs",
  sections: [
    {
      h: "Quantum layer",
      body: (
        <Table
          head={["Item", "Value"]}
          rows={[
            ["Signature scheme", "leanSPHINCS v0.1, stateless and hash-based"],
            ["Signature size", "6,772 bytes"],
            ["Public key", "40 bytes"],
            ["Signing requests per key", "130,687 at most; the app moves on at 100,000"],
            ["Gas per spend", "about 295,000, measured on chain 4663"],
            ["Key source", "A 24-word phrase, or 32 random bytes from the device"],
            ["Signed fields", "10"],
            ["Exit delay", "7 days"],
            ["Exit window", "7 days"],
            ["Vault cap", "0.05 ETH"],
          ]}
        />
      ),
    },
    {
      h: "Quantum Vault deployments",
      body: (
        <Table
          head={["Item", "Value"]}
          rows={[
            ["Vault, chain 4663", contractLink(EXPLORER, VAULT)],
            ["Vault, testnet 46630", contractLink(EXPLORER_TESTNET, VAULT_TESTNET)],
            ["Verifier, both chains", contractLink(EXPLORER, VERIFIER)],
            ["Verifier code hash", <code style={{ overflowWrap: "anywhere" }}>0x7f4f01064748f915da5d2761162d0899c90e50e4071630be24cde7e2200375ba</code>],
            ["Source", "Version 3, verified on both chains"],
            ["Settings", "Vault cap 0.05 ETH, exit delay 7 days, no admin"],
          ]}
        />
      ),
    },
    {
      h: "Protection",
      body: (
        <Table
          head={["Item", "Value"]}
          rows={[
            ["Shield rules", "40 stable rule codes"],
            ["Token checks", "10"],
            ["Tax limit", "10%"],
            ["Top-ten holder limit", "30%"],
            ["Check cache", "60 seconds"],
            ["Look-alike match", "4 leading and 4 trailing characters"],
          ]}
        />
      ),
    },
    {
      h: "Keys and channels",
      body: (
        <Table
          head={["Item", "Value"]}
          rows={[
            ["Passkey verification on chain", "31,782 gas"],
            ["Post-quantum schemes", <>ML-DSA-44, ML-DSA-65, SLH-DSA-128s <span className="doc-status planned">Planned</span></>],
            ["Switch timelock", <>48 hours <span className="doc-status planned">Planned</span></>],
            ["Key exchange", <>X-Wing (ML-KEM-768 with X25519) <span className="doc-status planned">Planned</span></>],
            ["Session cipher", <>AES-256-GCM <span className="doc-status planned">Planned</span></>],
            ["Backup", "scrypt (N = 2^17, r = 8, p = 1) with AES-256-GCM"],
          ]}
        />
      ),
    },
  ],
};

const glossary: DocPage = {
  slug: "glossary",
  title: "Glossary",
  lead: "The words these docs use, in one line each.",
  keywords: "terms definitions words",
  sections: [
    {
      h: "Terms",
      body: (
        <Table
          head={["Term", "Meaning"]}
          rows={[
            ["Quantum Key", "The reusable hash-based key that signs next to your wallet"],
            ["Stateless signature", "One that needs no memory of earlier signatures, unlike a one-time key"],
            ["One-time key", "A key that may sign exactly once; the app used them before the Quantum Key"],
            ["Rotation", "Replacing a vault's Quantum Key, signed by the key it replaces"],
            ["Nonce", "The counter of a vault's spends; it never goes back"],
            ["Classical exit", "A recovery path that needs only the wallet key and waits out a delay"],
            ["Shor's algorithm", "A quantum algorithm that breaks elliptic-curve signatures such as ECDSA"],
            ["Grover's search", "A quantum search that halves the security bits of a hash preimage"],
            ["Deny by default", "A request passes only when a rule allows it"],
            ["Fail closed", "A missing answer counts as a refusal"],
            ["Look-alike", "An address built to match the visible start and end of one you know"],
            ["Crypto agility", "Changing signature schemes without moving funds"],
            ["Quantum Switch", "Moving the account to post-quantum signatures behind a timelock"],
          ]}
        />
      ),
    },
  ],
};

export const DEVELOPERS: DocPage[] = [api, specifications, glossary];
