import { useState, type ReactNode } from "react";
import { api, type CampaignStanding } from "../lib/api";
import { fmtEth, shortAddr, when } from "../lib/format";
import { campaignStore, countdownParts, loadCampaign, pct, PHASE_LABEL, phaseOf, qiw, untilTarget } from "../lib/rewards";
import { accountStore } from "../lib/state";
import { useStore } from "../lib/store";
import { connectOrHelp } from "../native/Connect";
import { useNow, usePoll } from "../native/hooks";
import { Icon } from "../native/icons";
import { Chip, Skeleton } from "../native/ui";
import "./rewards.css";

export function RewardsCard(): ReactNode {
  const account = useStore(accountStore);
  const { data, failed } = useStore(campaignStore);
  const [standing, setStanding] = useState<{ address: string; data: CampaignStanding | null } | null>(null);
  const [open, setOpen] = useState(false);
  const now = useNow(1000);

  usePoll(
    async () => {
      await loadCampaign();
      if (!account) return;
      const s = await api.campaignStanding(account).catch(() => null);
      setStanding((prev) => (s ? { address: account, data: s } : prev?.address === account && prev.data ? prev : { address: account, data: null }));
    },
    30_000,
    [account],
  );

  if (!data) {
    if (failed) return null;
    return (
      <section className="card rcard" aria-busy="true">
        <div className="rcard-head">
          <Skeleton w={42} h={42} r={14} />
          <div className="rcard-skel"><Skeleton w={130} /><Skeleton w={180} h={12} /></div>
        </div>
        <Skeleton h={46} r={14} />
      </section>
    );
  }

  const round = data.round;
  if (!round) return null;
  const phase = phaseOf(round, now);
  const fetched = account && standing?.address === account ? standing : null;
  const own = fetched?.data ?? null;
  const mine = account ? shortAddr(account).toLowerCase() : null;
  const top = data.leaderboard.slice(0, 10);

  return (
    <section className="card rcard">
      <div className="rcard-head">
        <span className="card-icon">{Icon.podium}</span>
        <div>
          <b>Quantum Rewards</b>
          <small>Round {round.id} · <span className="mono">{qiw(round.pool)} {data.token}</span> pool</small>
        </div>
        <Chip tone={phase === "live" ? "accent" : "muted"}>{PHASE_LABEL[phase]}</Chip>
      </div>

      <div className="rcard-clock">
        <span>{phase === "live" ? "Ends in" : phase === "upcoming" ? "Starts in" : "Ended"}</span>
        <b className="mono" role="timer">
          {phase === "ended" ? when(round.end) : countdownParts(untilTarget(round, phase, now)).map(([n, u]) => `${n}${u}`).join(" ")}
        </b>
      </div>

      {!account && <button className="btn ghost" onClick={() => void connectOrHelp()}>Connect to see your standing</button>}
      {account && !fetched && <Skeleton h={124} r={14} />}
      {own && (
        <div className="rcard-stats">
          <div><b className="mono">{fmtEth(own.volumeWei, 4)} ETH</b><small>Your volume</small></div>
          <div>
            <b className="mono">{own.rank === null ? "-" : `#${own.rank}`}</b>
            <small>{own.rank === null ? `Rank from ${data.rules.minVolumeEth} ETH` : own.eligible ? "Rank" : `Rank · top ${data.rules.topN} share`}</small>
          </div>
          <div><b className="mono">{pct(own.sharePct)}</b><small>Share of pool</small></div>
          <div className={own.eligible ? "hot" : ""}><b className="mono">{qiw(own.estimatedReward)} {data.token}</b><small>Estimated</small></div>
        </div>
      )}

      <button className="rcard-toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span>{Icon.podium}Top 10</span>
        {Icon.chevron}
      </button>
      {open &&
        (top.length === 0 ? (
          <p className="msg center">{phase === "upcoming" ? "The board opens when the round starts" : "No trades on the board yet"}</p>
        ) : (
          <ol className="board">
            {top.map((e) => {
              const me = own !== null && own.rank === e.rank && e.address.toLowerCase() === mine;
              return (
                <li key={e.rank} className={me ? "me" : ""}>
                  <span className="board-rank mono">{e.rank}</span>
                  <span className="rcard-addr mono">{e.address}</span>
                  {me && <span className="tag accent">You</span>}
                  <span className="rcard-v">
                    <b className="mono">{fmtEth(e.volumeWei, 4)} ETH</b>
                    <small className="mono">{pct(e.sharePct)} · {qiw(e.estimatedReward)} {data.token}</small>
                  </span>
                </li>
              );
            })}
          </ol>
        ))}
    </section>
  );
}
