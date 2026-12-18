import type { DocPage } from "../types";
import { Code, DocLink, KeyIdea, Steps, Table } from "../ui";

const quantumTrade: DocPage = {
  slug: "quantum-trade",
  title: "Quantum Trade",
  status: "Live",
  lead: "New tokens appear the moment they launch, priced straight from their pools, and every buy runs Quantum Check first.",
  keywords: "trade buy sell launch tokens market price swap quote slippage",
  sections: [
    {
      h: "A live index",
      body: (
        <p>
          The index follows the launch events of every launchpad generation on the chain, V1, V2 and V3, as they happen. For each
          token it reads the name, symbol, logo, description and links from the token contract itself, then prices it from its
          pool or bonding curve. Prices on screen are read once an hour, with the launchpad's public market data filling the gaps. When you
          trade, the quote reads the pool at that moment, so the amount you sign for is never an hour old. There is no listing step and no hand-picked list. Tokens whose pool route has
          been verified trade right in the app; the rest are listed with their price and chart.
        </p>
      ),
    },
    {
      h: "A buy, step by step",
      body: (
        <Steps
          items={[
            ["Pick", "Choose a token from the live list or paste its address."],
            ["Check", <p>Quantum Check runs the ten checks. With Quantum Shield on, the default, a reject stops the buy. See <DocLink to="quantum-check">Quantum Check</DocLink>.</p>],
            ["Quote", "An exact-in, single-hop quote straight from the pool, with the minimum you accept."],
            ["Hold to confirm", "Press and hold to buy. A stray tap never spends."],
            ["Settle", "The transaction is tracked until it lands, then added to your history."],
          ]}
        />
      ),
    },
    {
      h: "Minimum received",
      body: (
        <>
          <Code label="minimum out">{`minOut = quote × (10,000 − slippageBps) / 10,000

default slippage   100 bps (1%)
maximum slippage   5,000 bps (50%)`}</Code>
          <p>
            The swap reverts if the pool would pay less than the minimum, so a quote can never turn into a worse fill. A sell
            approves the exact amount it spends, never an unlimited allowance, and every swap expires ten minutes after it is
            built.
          </p>
        </>
      ),
    },
  ],
};

const quantumSwap: DocPage = {
  slug: "quantum-swap",
  title: "Quantum Swap",
  status: "Live",
  lead: "Bring ETH onto chain 4663 from other networks in one flow, with the full cost up front and every step kept in your history.",
  keywords: "bridge swap move networks deposit",
  sections: [
    {
      h: "The flow",
      body: (
        <Steps
          items={[
            ["Choose", "Pick the source network and the amount."],
            ["Quote", "See the fee, the amount that arrives and the expected time before you sign anything."],
            ["Sign", "Hold Bridge in, then confirm each step of the route in your wallet. In a route with more than one step, each step waits for the one before it to confirm, and a quote older than 45 seconds is fetched again first."],
            ["Track", "The move is followed by its request id until the ETH lands on chain 4663."],
            ["Keep", "The finished move stays in your history with the transaction on each side."],
          ]}
        />
      ),
    },
    {
      h: "Every step is checked",
      body: (
        <KeyIdea title="A route is verified before you see it">
          Each step a route returns is checked by our API first: it must run on the network you chose, call a real contract and
          never spend more than the amount you entered. The arriving amount must be positive and below what you send. A route
          that fails any of these never reaches your screen.
        </KeyIdea>
      ),
    },
    {
      h: "Under the hood",
      body: (
        <Table
          head={["Call", "Response"]}
          rows={[
            [<code>POST /api/bridge/quote</code>, <><code>requestId</code>, <code>steps</code>, <code>amountOut</code>, <code>feeWei</code>, <code>etaSeconds</code></>],
            [<code>GET /api/bridge/status/:requestId</code>, <>Status plus <code>originTx</code> and <code>destinationTx</code></>],
          ]}
        />
      ),
    },
  ],
};

const quantumReceive: DocPage = {
  slug: "quantum-receive",
  title: "Quantum Receive",
  status: "Live",
  lead: "A payment code that tells the sender's wallet exactly where to pay and on which chain.",
  keywords: "receive qr code payment uri deposit address",
  sections: [
    {
      h: "Payment codes",
      body: (
        <>
          <Code label="payment uris">{`ethereum:0xYourAddress@4663
ethereum:0xVault@4663/depositTo?address=0xYourAddress`}</Code>
          <p>
            The first pays your address. The second calls <code>depositTo</code> on the Quantum Vault, so the ETH lands behind
            quantum keys without ever touching your ordinary address. Anyone may fund a vault this way.
          </p>
        </>
      ),
    },
    {
      h: "The chain is in the code",
      body: (
        <KeyIdea title="No wrong-network payments">
          The <code>@4663</code> suffix carries the chain id. A wallet that reads the code switches to the right chain before it
          pays, instead of sending to the same address on another network.
        </KeyIdea>
      ),
    },
  ],
};

export const TRADE: DocPage[] = [quantumTrade, quantumSwap, quantumReceive];
