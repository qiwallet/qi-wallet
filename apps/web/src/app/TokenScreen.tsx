import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, errorMessage, isAddress, logoFallback, logoSrc, type LaunchpadTokenDetail, type SocialKind, type TokenResult } from "../lib/api";
import { ago, fmtNum, fmtPct, fmtPrice, money, safeBig } from "../lib/format";
import { refreshEthUsd } from "../lib/session";
import { accountStore, balancesStore, market, settings } from "../lib/state";
import { useStore } from "../lib/store";
import { addressUrl } from "../lib/wallet";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { usePoll } from "../native/hooks";
import { CopyButton, Empty, Glyph, GroupedAddress, Section, Skeleton, TokenLogo } from "../native/ui";
import { CheckCard } from "./CheckCard";
import { PriceChart } from "./PriceChart";
import { TradePanel } from "./TradePanel";
import { isOfficial, OfficialChip } from "./OfficialToken";
import { checkState } from "./parts";

const SOCIALS: { key: SocialKind; label: string; icon: ReactNode }[] = [
  { key: "website", label: "Website", icon: Icon.globe },
  { key: "twitter", label: "Posts", icon: Icon.feed },
  { key: "telegram", label: "Chat", icon: Icon.chat },
  { key: "discord", label: "Community", icon: Icon.people },
  { key: "farcaster", label: "Feed", icon: Icon.feed },
];

const safeUrl = (u: string): string | null => {
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
};

type Props = { address: string; back: () => void; backLabel: string };

export function TokenScreen({ address, back, backLabel }: Props): ReactNode {
  const valid = isAddress(address);
  const [detail, setDetail] = useState<LaunchpadTokenDetail | null>(null);
  const [listed, setListed] = useState<boolean | null>(null);
  const [check, setCheck] = useState<TokenResult | null>(null);
  const [checkError, setCheckError] = useState("");
  const [scanning, setScanning] = useState(false);
  const scanId = useRef(0);
  const [more, setMore] = useState(false);
  const [held, setHeld] = useState<{ account: string; token: string; balance: bigint; decimals: number } | null>(null);
  const account = useStore(accountStore);
  const balances = useStore(balancesStore);
  const { ethUsd } = useStore(market);
  const { currency } = useStore(settings);

  usePoll(async () => {
    if (!valid || listed === false) return;
    try {
      setDetail(await api.launchpadToken(address));
      setListed(true);
    } catch (e) {
      // Only a clear answer means not listed; a rate limit or a network blip keeps polling.
      if (e instanceof ApiError && (e.status === 404 || e.status === 400)) setListed(false);
    }
  }, 5 * 60_000, [address, valid]);

  // Read straight from the token, so Sell works for a token outside the balance list.
  const tradable = detail?.tradable === true;
  const loadHeld = async (): Promise<void> => {
    const owner = accountStore.get();
    if (!valid || !owner || !tradable) return;
    try {
      const r = await api.tokenBalance(owner, address);
      if (accountStore.get() === owner) setHeld({ account: owner, token: address.toLowerCase(), balance: safeBig(r.balance), decimals: r.decimals });
    } catch {
      return;
    }
  };
  usePoll(loadHeld, 60_000, [address, valid, account, tradable]);

  const scan = (fresh: boolean): void => {
    const id = ++scanId.current;
    setScanning(true);
    if (!fresh) {
      setCheck(null);
      setCheckError("");
    }
    api
      .token(address, fresh)
      .then((r) => { if (scanId.current === id) { setCheck(r); setCheckError(""); } })
      .catch((e) => { if (scanId.current === id) setCheckError(errorMessage(e)); })
      .finally(() => { if (scanId.current === id) setScanning(false); });
  };

  useEffect(() => {
    if (!valid) return;
    scan(false);
    if (ethUsd === null) void refreshEthUsd();
    return () => { scanId.current += 1; };
  }, [address, valid]);

  const own = balances && balances.address === account ? balances : null;
  const listedHeld = own?.data.tokens.find((t) => t.address.toLowerCase() === address.toLowerCase());
  const direct = held && held.account === account && held.token === address.toLowerCase() ? held : null;
  const tokenBalance = direct ? direct.balance : listedHeld ? safeBig(listedHeld.balance) : 0n;
  const decimals = direct?.decimals ?? listedHeld?.decimals ?? detail?.decimals ?? check?.token.decimals ?? 18;
  const name = detail?.name ?? check?.token.name ?? "";
  const symbol = detail?.symbol ?? check?.token.symbol ?? "";
  const title = symbol || "Token";

  if (!valid) {
    return (
      <Screen title="Token" back={back} backLabel={backLabel}>
        <Empty icon={Icon.search} title="That is not a valid address" />
      </Screen>
    );
  }

  const top = (
    <div className="tk-top">
      <TokenLogo src={detail ? logoSrc(detail.address, detail.logo) : null} fallback={detail ? logoFallback(detail.logo) : null} symbol={symbol || "?"} size={56} />
      <div className="tk-id">
        <h1 className="display">{name || <Skeleton w={140} h={26} />}</h1>
        <span className="mono">{symbol}</span>
      </div>
      {isOfficial(address) && <OfficialChip />}
      {detail && (
        <div className="tk-price">
          <b className="mono">{detail.priceEth === null ? "-" : fmtPrice(detail.priceEth, ethUsd, currency)}</b>
          {detail.change1h !== null && <span className={`tok-chg mono ${detail.change1h >= 0 ? "up" : "down"}`}>{fmtPct(detail.change1h)} 1h</span>}
        </div>
      )}
    </div>
  );

  return (
    <Screen title={title} back={back} backLabel={backLabel} top={top}>
      {detail && <PriceChart address={detail.address} />}
      {listed === null && <Skeleton h={214} r={24} />}
      {detail && (
        <div className="stats">
          <div><small>Market cap</small><b className="mono">{detail.marketCapEth === null ? "-" : money(detail.marketCapEth, ethUsd, currency)}</b></div>
          <div><small>Liquidity</small><b className="mono">{detail.liquidityEth === null ? "-" : money(detail.liquidityEth, ethUsd, currency)}</b></div>
          <div><small>Age</small><b className="mono">{detail.createdAt ? ago(detail.createdAt) : "-"}</b></div>
        </div>
      )}
      {listed === null && <div className="stats"><Skeleton h={52} r={14} /><Skeleton h={52} r={14} /><Skeleton h={52} r={14} /></div>}

      <CheckCard result={check} error={checkError} scanning={scanning} onRescan={() => scan(true)} />

      {detail && !detail.tradable && <LaunchVenue token={detail} />}
      {detail?.tradable && (
        <TradePanel
          token={detail}
          check={checkState(check, checkError)}
          onRescan={() => scan(true)}
          rescanning={scanning}
          decimals={decimals}
          tokenBalance={tokenBalance}
          ethBalance={own ? safeBig(own.data.eth) : null}
          account={account}
          onTraded={() => void loadHeld()}
        />
      )}

      {detail?.description && (
        <Section title="About">
          <p className={`about ${more ? "open" : ""}`}>{detail.description}</p>
          {detail.description.length > 180 && <button className="link-btn" onClick={() => setMore((v) => !v)}>{more ? "Less" : "More"}</button>}
        </Section>
      )}

      {detail && Object.keys(detail.socials).length > 0 && (
        <Section title="Links">
          <div className="links">
            {SOCIALS.map((s) => {
              const url = detail.socials[s.key] ? safeUrl(detail.socials[s.key]!) : null;
              return url ? <a key={s.key} className="link-chip" href={url} target="_blank" rel="noopener noreferrer">{s.icon}{s.label}</a> : null;
            })}
          </div>
        </Section>
      )}

      <Section title="Contract">
        <div className="addr-box">
          <GroupedAddress address={address} />
          <div className="row-actions">
            <CopyButton text={address} done="Address copied" />
            <a className="btn quiet sm" href={addressUrl(address)} target="_blank" rel="noopener noreferrer">{Icon.external}Explorer</a>
          </div>
        </div>
      </Section>
    </Screen>
  );
}

function LaunchVenue({ token }: { token: LaunchpadTokenDetail }): ReactNode {
  const onCurve = token.stage === "curve";
  const progress = onCurve ? token.curveProgress : null;
  return (
    <section className="trade-panel">
      <div className="venue-head">
        <Glyph tone="info" size={26} />
        <span>
          <b>{onCurve ? "Trades on its launch curve" : "Trades on its launch pool"}</b>
          <small className="mono">Launchpad V{token.version}</small>
        </span>
      </div>
      {progress !== null && (
        <div className="venue-progress">
          <div className="venue-bar" role="progressbar" aria-label="Curve progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
            <i style={{ width: `${progress}%` }} />
          </div>
          <small className="mono">{progress.toFixed(1)}% to graduation</small>
        </div>
      )}
    </section>
  );
}
