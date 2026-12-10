import { useMemo, useState, type ReactNode } from "react";
import { formatEther } from "viem";
import { navigate } from "../lib/router";
import { copyText } from "../lib/feedback";
import { fmtEth, fmtNum, fmtUnits, money, safeBig, shortAddr } from "../lib/format";
import { history } from "../lib/history";
import { ALLOCATION, campaignStore, qiw } from "../lib/rewards";
import { seedStore } from "../lib/keystore";
import { useEthPrice, usd } from "../lib/ethPrice";
import { balancesFailed, refreshBalances } from "../lib/session";
import { accountStore, balancesStore, market, ownRadarStore, setSetting, settings } from "../lib/state";
import { useStore } from "../lib/store";
import { logoFallback, logoSrc, type WalletToken } from "../lib/api";
import { QubitButton } from "../components/QubitButton";
import { ActivityList, forAccount } from "../app/Activity";
import { EthSheet } from "../app/EthSheet";
import { InviteCard } from "../app/InviteCard";
import { RewardsCard } from "../app/RewardsCard";
import { ReceiveSheet } from "../app/ReceiveSheet";
import { SwapSheet } from "../app/SwapSheet";
import { radarScores, ScoreChips } from "../app/parts";
import { shieldOn } from "../app/shield";
import { connectOrHelp } from "./Connect";
import { Identicon } from "./Identicon";
import { Icon } from "./icons";
import { Screen } from "./Screen";
import { Chip, Empty, Section, Skeleton, Spinner, Switch, TokenLogo } from "./ui";

type SheetName = "receive" | "swap" | "eth" | null;

const HIDDEN = "••••••";

/** Live ETH/USD; the reading also prices the balances below. */
function EthLive(): ReactNode {
  const { price, move } = useEthPrice();
  return (
    <span className={`w-eth ${move ?? ""}`} role="status" aria-label={price === null ? "ETH price loading" : `ETH price ${usd(price)}`}>
      <i className="live-dot" aria-hidden="true" />
      <small>ETH</small>
      <b className="mono">{price === null ? <Skeleton w={64} h={12} r={4} /> : usd(price)}</b>
    </span>
  );
}

export function WalletScreen(): ReactNode {
  const account = useStore(accountStore);
  const balances = useStore(balancesStore);
  const radar = useStore(ownRadarStore);
  const { ethUsd } = useStore(market);
  const { hideBalances, currency } = useStore(settings);
  const seed = useStore(seedStore);
  const items = useStore(history);
  const guarded = useStore(shieldOn);
  const stakingPool = useStore(campaignStore).data?.allocation.staking ?? ALLOCATION.staking;
  const failedFor = useStore(balancesFailed);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [retrying, setRetrying] = useState(false);

  const data = balances && balances.address === account ? balances.data : null;
  const failed = account !== null && data === null && failedFor === account;
  const mine = useMemo(() => forAccount(items, account), [items, account]);
  const retry = (): void => {
    setRetrying(true);
    void refreshBalances().finally(() => setRetrying(false));
  };
  const ethAmount = data ? Number(formatEther(safeBig(data.eth))) : 0;
  const total = useMemo(() => (data ? ethAmount + data.tokens.reduce((n, t) => n + (t.valueEth ?? 0), 0) : null), [data, ethAmount]);
  const showUsd = currency === "USD" && ethUsd !== null;
  const scores = radar && radar.address === account ? (radar.data ? radarScores(radar.data) : { quantum: null, drain: null, approval: null }) : null;
  const mask = (s: string): string => (hideBalances ? HIDDEN : s);

  const needAccount = (fn: () => void) => (): void => {
    if (account) fn();
    else void connectOrHelp();
  };

  const actions: { label: string; icon: ReactNode; run: () => void }[] = [
    { label: "Transfer", icon: Icon.quantum, run: () => navigate("/app/quantum?new=1") },
    { label: "Receive", icon: Icon.receive, run: needAccount(() => setSheet("receive")) },
    { label: "Swap", icon: Icon.swap, run: needAccount(() => setSheet("swap")) },
    { label: "Trade", icon: Icon.trade, run: () => navigate("/app/trade") },
  ];

  const top = (
    <div className="w-top">
      {account ? (
        <button className="w-id" onClick={() => void copyText(account, "Address copied")} aria-label="Copy wallet address">
          <Identicon address={account} size={40} />
          <span className="w-addr mono">{shortAddr(account)}</span>
          <span className="w-copy">{Icon.copy}</span>
        </button>
      ) : (
        <span className="w-brand">
          <img src="/brand/app-icon-192.png" alt="" width="40" height="40" />
          <b className="display">Qi Wallet</b>
        </span>
      )}
      <span className="w-top-actions">
        <button className="icon-btn" onClick={() => navigate("/app/mind")} aria-label="Qi Mind">{Icon.mind}</button>
        {!account && <button className="btn sm" onClick={() => void connectOrHelp()}>Connect</button>}
      </span>
    </div>
  );

  return (
    <Screen title="Wallet" top={top}>
      <section className="balance-card">
        <i className="balance-lattice" aria-hidden="true" />
        <div className="balance-head">
          <span className="balance-label">Total value</span>
          <span className="balance-tools">
            <EthLive />
            {account && (
              <button className="icon-btn sm" onClick={() => setSetting("hideBalances", !hideBalances)} aria-label={hideBalances ? "Show balances" : "Hide balances"} aria-pressed={hideBalances}>
                {hideBalances ? Icon.eyeOff : Icon.eye}
              </button>
            )}
          </span>
        </div>
        {account ? (
          <>
            <div className="balance-amount mono">
              {total !== null ? mask(money(total, ethUsd, currency)) : failed ? "-" : <Skeleton w={180} h={40} r={12} />}
            </div>
            <div className="balance-sub mono">{total !== null && showUsd ? mask(`${fmtNum(total, 5)} ETH`) : " "}</div>
          </>
        ) : (
          <div className="balance-connect">
            <div className="balance-amount mono">{currency === "USD" ? "$0.00" : "0 ETH"}</div>
            <QubitButton size="sm" onClick={() => void connectOrHelp()}>Connect wallet</QubitButton>
          </div>
        )}
        <div className="balance-status">
          <i className={`live-dot ${guarded ? "" : "off"}`} aria-hidden="true" />
          <span>Quantum Shield {guarded ? "on" : "off"}{seed ? " · Quantum Key ready" : ""}</span>
          <Switch label="Quantum Shield" checked={guarded} onChange={(v) => shieldOn.set(v)} />
        </div>
        {account && <ScoreChips scores={scores} onClick={() => navigate(`/app/radar?address=${account}`)} />}
      </section>

      <div className="qactions">
        {actions.map((a) => (
          <button key={a.label} className="qaction" onClick={a.run} aria-label={`Quantum ${a.label}`}>
            <span className="qaction-orb">{a.icon}</span>
            <span className="qaction-label"><small>Quantum</small>{a.label}</span>
          </button>
        ))}
      </div>

      <RewardsCard />

      {account && (
        <Section title="Assets">
          {failed ? (
            <Empty
              icon={Icon.refresh}
              title="Balances could not load"
              action={<button className="btn ghost sm" onClick={retry} disabled={retrying} aria-busy={retrying}>{retrying && <Spinner />}Retry</button>}
            />
          ) : (
            <>
              <div className="list">
                <button className="asset" onClick={() => setSheet("eth")}>
                  <span className="eth-logo" aria-hidden="true">Ξ</span>
                  <span className="asset-text"><b>ETH</b><small>Ether</small></span>
                  <span className="asset-right">
                    {data ? <><b className="mono">{mask(fmtEth(safeBig(data.eth)))}</b><small className="mono">{mask(money(ethAmount, ethUsd, showUsd ? "USD" : "ETH"))}</small></> : <Skeleton w={70} />}
                  </span>
                </button>
                {data === null && [0, 1].map((i) => <div key={i} className="asset"><Skeleton w={40} h={40} r={20} /><span className="asset-text"><Skeleton w={90} /></span></div>)}
                {data?.tokens.map((t) => <TokenRow key={t.address} token={t} mask={mask} ethUsd={ethUsd} usd={showUsd} />)}
              </div>
              {data && data.tokens.length === 0 && (
                <Empty icon={Icon.trade} title="No tokens yet" action={<button className="btn ghost sm" onClick={() => navigate("/app/trade")}>Explore Quantum Trade</button>} />
              )}
            </>
          )}
        </Section>
      )}

      <section className="card staking">
        <span className="card-icon">{Icon.stake}</span>
        <div>
          <div className="card-title"><b>Quantum Staking</b><Chip tone="muted">Coming soon</Chip></div>
          <p>Lock QIW to access Qi Wallet perks.</p>
          <span className="staking-pool"><b className="mono">{qiw(stakingPool)} QIW</b> pool set aside</span>
        </div>
      </section>

      <InviteCard />

      <Section title="Activity" action={mine.length > 0 ? <button className="link-btn" onClick={() => navigate("/app/activity")}>See all</button> : undefined}>
        <ActivityList items={mine} limit={5} />
      </Section>

      {account && (
        <>
          <ReceiveSheet open={sheet === "receive"} onClose={() => setSheet(null)} account={account} />
          <SwapSheet open={sheet === "swap"} onClose={() => setSheet(null)} account={account} />
          <EthSheet
            open={sheet === "eth"}
            onClose={() => setSheet(null)}
            account={account}
            balanceWei={data ? safeBig(data.eth) : null}
            onAction={(next) => setSheet(next)}
          />
        </>
      )}
    </Screen>
  );
}

function TokenRow({ token: t, mask, ethUsd, usd }: { token: WalletToken; mask: (s: string) => string; ethUsd: number | null; usd: boolean }): ReactNode {
  return (
    <button className="asset" onClick={() => navigate(`/app/token?address=${t.address}`)}>
      <TokenLogo src={logoSrc(t.address, t.logo)} fallback={logoFallback(t.logo)} symbol={t.symbol} />
      <span className="asset-text"><b>{t.symbol}</b><small>{t.name}</small></span>
      <span className="asset-right">
        <b className="mono">{mask(fmtUnits(t.balance, t.decimals, 4))}</b>
        <small className="mono">{t.valueEth === null ? "" : mask(money(t.valueEth, ethUsd, usd ? "USD" : "ETH"))}</small>
      </span>
    </button>
  );
}
