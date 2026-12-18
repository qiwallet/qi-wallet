import { BRAND } from "@qi/core/brand";
import type { DocPage } from "../types";
import { Cards, Code, DocLink, KeyIdea, Steps, Table } from "../ui";

/** Round 1 opens 2026-12-18 18:00 UTC (config/campaign.json); the page reads as Next until then. */
const ROUND_ONE_START_MS = Date.UTC(2026, 11, 18, 3);

export const QUANTUM_REWARDS: DocPage = {
  slug: "quantum-rewards",
  title: "Quantum Rewards",
  status: Date.now() >= ROUND_ONE_START_MS ? "Live" : "Next",
  lead: "10,000,000 QIW, 1% of the fixed supply, set aside for the people who use Qi Wallet. Most of it is shared round by round among traders, by volume that is verified on chain.",
  keywords: "contract address ca official token rewards campaign volume rounds leaderboard board qiw allocation staking share cap minimum payout multisig fair play",
  sections: [
    {
      h: "The allocation",
      body: (
        <>
          <Table
            head={["Part", "QIW", "Share of supply", "Status"]}
            rows={[
              ["Volume campaign", <span className="mono">7,000,000</span>, <span className="mono">0.7%</span>, "Rounds from December 18, 2026, 18:00 UTC, paid after each round"],
              ["Quantum Staking", <span className="mono">3,000,000</span>, <span className="mono">0.3%</span>, "Coming soon"],
              [<b>Total</b>, <b className="mono">10,000,000</b>, <b className="mono">1%</b>, <>Of the fixed <span className="mono">1,000,000,000</span> supply</>],
            ]}
          />
          <p>
            The pool can grow later. The figures in force are always the ones served by <code>GET /api/campaign</code>, which
            the app and the website read live. Quantum Staking is not available yet; its pool is announced now so the full
            allocation is public from the start.
          </p>
        </>
      ),
    },
    {
      h: "The official QIW contract",
      body: (
        <>
          <Code label="QIW on chain 4663">{BRAND.token.address}</Code>
          <p>
            There is one QIW contract: fixed supply of <span className="mono">1,000,000,000</span>, 18 decimals. Names and tickers are
            not unique on chain, so the address is the only identity. <DocLink to="/docs/quantum-trade">Quantum Trade</DocLink> shows it
            first with an Official mark.
          </p>
        </>
      ),
    },
    {
      h: "What counts",
      body: (
        <Cards
          items={[
            ["Quantum Trade", "Buys and sells of launch tokens through the swap Qi Wallet builds. Volume is the ETH side of each swap."],
            ["Quantum Swap", "ETH bridged in to chain 4663 with a quote from Qi Wallet. Volume is the amount that arrives."],
            ["Not counted", "Swaps built anywhere else, plain transfers, failed or refunded moves, and anything outside a round's window."],
          ]}
        />
      ),
    },
    {
      h: "How a trade is verified",
      body: (
        <>
          <Steps
            items={[
              ["Trade", "You buy or sell in Quantum Trade. The swap Qi Wallet builds carries a short attribution marker at the end of its calldata. The router reads its arguments by position and ignores the extra bytes."],
              ["Report", "When the trade lands, the app sends its transaction hash to the API. Nothing else is sent."],
              ["Check", "The API reads the transaction and its receipt from the chain. It must be sent to the swap router, end with the marker, succeed and swap in at least one launch pool paired with ETH."],
              ["Credit", "The ETH side of each swap is credited to the address that sent the transaction, in the round whose window holds its block time. A hash counts once, however often it is reported."],
            ]}
          />
          <KeyIdea title="Bridge moves are matched to our quotes">
            Every Quantum Swap quote is remembered by its request id for 48 hours, with its recipient and the amount it delivers.
            When the bridge reports the move as complete, that amount is credited to the recipient. A move Qi Wallet did not
            quote, or one that failed or was refunded, never counts.
          </KeyIdea>
        </>
      ),
    },
    {
      h: "Rounds",
      body: (
        <>
          <p>
            The volume pool is split into rounds with a fixed start and end. Each round has its own pool and its own public
            board, and volume never carries over from one round to the next. The current round, its pool and its countdown are
            on the wallet home screen and on the website.
          </p>
          <p>
            A trade belongs to the round whose window holds its block time. A bridge move belongs to the round in which it is
            credited. On equal volume, the address that traded first ranks higher.
          </p>
        </>
      ),
    },
    {
      h: "Your share",
      body: (
        <>
          <Code label="share of a round">{`eligible   volume >= minVolumeEth and rank <= topN
share      min(volume / topVolume, maxSharePct / 100)
estimate   share × round pool

topVolume  total volume of the eligible addresses`}</Code>
          <Table
            head={["Rule", "Meaning"]}
            rows={[
              [<code>topN</code>, "How many addresses share the round pool, ranked by volume"],
              [<code>maxSharePct</code>, "The most any one address can take, as a percent of the round pool"],
              [<code>minVolumeEth</code>, "The least volume, in ETH, an address needs before it is ranked"],
            ]}
          />
          <p>
            The current values are shown on the round card and served under <code>rules</code>. Any part of a share above the
            cap is not passed on to other addresses; it stays in the allocation. The estimate in the app moves as others trade
            and becomes final when the round closes and the fair play review is done.
          </p>
        </>
      ),
    },
    {
      h: "Fair play",
      body: (
        <>
          <p>Volume that exists only to climb the board can be excluded at the team's discretion. That includes:</p>
          <ul>
            <li>Wash trading: buying and selling the same token back and forth to inflate volume.</li>
            <li>Self-trading between linked wallets, where one person trades against their own addresses.</li>
            <li>Sybil splitting: spreading one person's volume across many addresses to get around the cap.</li>
            <li>Contract loops: swaps repeated by a script or contract only to add volume.</li>
          </ul>
          <p>Excluded volume is removed before payout and the round is ranked again without it.</p>
        </>
      ),
    },
    {
      h: "Payout",
      body: (
        <KeyIdea title="From a disclosed team multisig, after each round">
          When a round closes and the review is done, the team sends QIW to each eligible address from a team multisig. The
          multisig address is published before the first payout, and every payout is a public transaction anyone can check on
          chain. Terms are in the <DocLink to="/legal/terms">Terms of Use</DocLink>.
        </KeyIdea>
      ),
    },
    {
      h: "Under the hood",
      body: (
        <Table
          head={["Call", "Response"]}
          rows={[
            [<code>GET /api/campaign</code>, <>Allocation, the current <code>round</code>, every round, <code>rules</code>, <code>totals</code> and the top 20 on the board</>],
            [<code>GET /api/campaign/:address</code>, <>The address's <code>volumeWei</code>, <code>trades</code>, <code>rank</code>, <code>sharePct</code> and <code>estimatedReward</code> in the current round</>],
            [<code>POST /api/campaign/record</code>, <>Reports a trade hash or a bridge request id for verification</>],
          ]}
        />
      ),
    },
  ],
};
