import type { ReactNode } from "react";
import type { Campaign } from "../lib/api";
import { fmtCompact, fmtEth, when } from "../lib/format";
import { launchApp } from "../lib/launch";
import { ALLOCATION, campaignStore, countdownParts, loadCampaign, pct, PHASE_LABEL, phaseOf, qiw, SUPPLY, untilTarget } from "../lib/rewards";
import { navigate } from "../lib/router";
import { useStore } from "../lib/store";
import { useNow, usePoll } from "../native/hooks";
import { Skeleton } from "../native/ui";
import { QubitButton } from "../components/QubitButton";

const RULES: [string, string][] = [
  ["Trade and Swap through Qi Wallet count","Buys and sells in Quantum Trade, and ETH bridged in with Quantum Swap."],
  ["Verified on chain", "Every trade is checked against the chain before it is credited, and counts once."],
  ["Paid at the end of each round", "QIW is sent from a disclosed team multisig once the round closes."],
];

const STATUS_CLASS = { live: "status-live", upcoming: "status-next", ended: "status-planned" } as const;

export function Rewards(): ReactNode {
  const { data, failed } = useStore(campaignStore);
  usePoll(loadCampaign, 60_000);

  const a = data?.allocation ?? ALLOCATION;
  const parts = Math.max(1, a.volume + a.staking);
  const volumeShare = (a.volume / parts) * 100;
  const showRound = data ? data.round !== null : !failed;

  return (
    <section className="rewards" id="rewards">
      <div className="wrap">
        <div className="section-head">
          <span className="eyebrow" data-reveal="eyebrow">Quantum Rewards</span>
          <h2 className="display" data-reveal="lines">Trade through Qi Wallet. Climb the board.</h2>
          <p data-reveal="up">QIW set aside for the people who use Qi Wallet. Most of it goes to traders, round by round, by verified volume.</p>
        </div>

        <div className={`rw-grid ${showRound ? "" : "solo"}`}>
          <article className="rw-alloc glass" data-reveal="card" data-tilt="4">
            <i className="rw-glow" aria-hidden="true" />
            <span className="rw-tag mono z1">Allocation</span>
            <div className="rw-total z2">
              <b className="mono">{qiw(a.total)}</b>
              <span className="mono">QIW</span>
            </div>
            <div className="rw-supply z1">
              <span className="rw-chip mono">{qiw((a.total / SUPPLY) * 100)}% of supply</span>
              <small>of the fixed {qiw(SUPPLY)} QIW</small>
            </div>
            <div
              className="rw-split z2"
              style={{ ["--v" as string]: `${volumeShare}%` }}
              role="img"
              aria-label={`${qiw(a.volume)} QIW for the volume campaign, ${qiw(a.staking)} QIW for Quantum Staking`}
            >
              <span className="v"><b className="mono">{fmtCompact(a.volume)}</b>Volume campaign</span>
              <span className="s"><b className="mono">{fmtCompact(a.staking)}</b>Quantum Staking</span>
            </div>
            <ul className="rw-parts z1">
              <li>
                <i className="rw-key v" aria-hidden="true" />
                <span className="rw-part">
                  Volume campaign
                  <small className="mono">{Math.round(volumeShare)}% · shared by round</small>
                </span>
                <b className="mono">{qiw(a.volume)} QIW</b>
              </li>
              <li>
                <i className="rw-key s" aria-hidden="true" />
                <span className="rw-part">
                  Quantum Staking
                  <small><span className="mono">{Math.round(100 - volumeShare)}%</span><span className="rw-soon">Coming soon</span></small>
                </span>
                <b className="mono">{qiw(a.staking)} QIW</b>
              </li>
            </ul>
          </article>

          {showRound && (
            <article className="rw-round glass" data-reveal="card" data-tilt="4">
              {data ? <RoundBody campaign={data} /> : <RoundSkeleton />}
            </article>
          )}
        </div>

        <ol className="rw-rules">
          {RULES.map(([t, b], i) => (
            <li key={t} data-reveal="up">
              <span className="mono">0{i + 1}</span>
              <div>
                <b>{t}</b>
                <p>{b}</p>
              </div>
            </li>
          ))}
        </ol>

        <div className="rw-cta" data-reveal="up">
          <QubitButton href="/app/trade" onClick={(e) => launchApp(e.currentTarget, "/app/trade")}>Open Quantum Trade</QubitButton>
          <QubitButton variant="glass" href="/docs/quantum-rewards" onClick={() => navigate("/docs/quantum-rewards")}>How rounds work</QubitButton>
        </div>
      </div>
    </section>
  );
}

function RoundBody({ campaign }: { campaign: Campaign }): ReactNode {
  const now = useNow(1000);
  const round = campaign.round;
  if (!round) return null;
  const phase = phaseOf(round, now);
  const top = campaign.leaderboard.slice(0, 5);
  const { totals, rules } = campaign;

  return (
    <>
      <div className="rw-round-head z1">
        <span className="rw-tag mono">Round {round.id}</span>
        <span className={`status ${STATUS_CLASS[phase]}`}>{PHASE_LABEL[phase]}</span>
      </div>

      <div className="rw-round-main z2">
        <div className="rw-pool">
          <span className="rw-label">Round pool</span>
          <b className="mono">{qiw(round.pool)}<span>QIW</span></b>
        </div>
        <div className="rw-clock">
          <span className="rw-label">{phase === "live" ? "Ends in" : phase === "upcoming" ? "Starts in" : "Ended"}</span>
          {phase === "ended" ? (
            <b className="rw-ended mono">{when(round.end)}</b>
          ) : (
            <span className="rw-cells" role="timer" aria-live="off">
              {countdownParts(untilTarget(round, phase, now)).map(([n, u]) => (
                <span key={u}><b className="mono">{n}</b><i>{u}</i></span>
              ))}
            </span>
          )}
        </div>
      </div>

      <dl className="rw-stats z1">
        <div><dt>Total volume</dt><dd className="mono">{fmtEth(totals.volumeWei, 4)} ETH</dd></div>
        <div><dt>Participants</dt><dd className="mono">{totals.participants.toLocaleString("en-US")}</dd></div>
        <div><dt>Trades</dt><dd className="mono">{totals.trades.toLocaleString("en-US")}</dd></div>
      </dl>

      <div className="rw-board-wrap z1">
        <div className="rw-board-h mono"><span>Top 5</span><span>Volume<em className="rw-share-h"> · share</em></span></div>
        {top.length === 0 ? (
          <p className="rw-empty">{phase === "upcoming" ? "The board opens when the round starts." : "No trades on the board yet."}</p>
        ) : (
          <ol className="rw-board">
            {top.map((e) => (
              <li key={e.rank}>
                <span className="rw-rank mono">{e.rank}</span>
                <span className="rw-addr mono">{e.address}</span>
                <b className="rw-vol mono">{fmtEth(e.volumeWei, 3)} ETH</b>
                <span className="rw-share mono">{pct(e.sharePct)}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="rw-terms mono z1">
        <span>Top {rules.topN} share the pool</span>
        <span>Cap {rules.maxSharePct}% each</span>
        <span>Min {rules.minVolumeEth} ETH</span>
      </div>
    </>
  );
}

function RoundSkeleton(): ReactNode {
  return (
    <>
      <div className="rw-round-head"><Skeleton w={90} h={12} /><Skeleton w={52} h={20} r={999} /></div>
      <div className="rw-round-main">
        <Skeleton w={200} h={40} r={10} />
        <Skeleton w={226} h={52} r={12} />
      </div>
      <Skeleton h={64} r={12} />
      <div className="rw-board">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} h={40} r={12} />)}</div>
    </>
  );
}
