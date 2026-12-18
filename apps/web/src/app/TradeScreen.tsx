import { useRef, useState, type ReactNode } from "react";
import { api, errorMessage, isAddress, listPace, logoFallback, logoSrc, type LaunchpadSort, type LaunchpadToken, type LaunchpadTokens } from "../lib/api";
import { ago, fmtPct, money, shortAddr } from "../lib/format";
import { navigate } from "../lib/router";
import { noteEthUsd } from "../lib/session";
import { market, settings } from "../lib/state";
import { useStore } from "../lib/store";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { useDebounced, useNow, usePoll } from "../native/hooks";
import { Empty, Glyph, Segmented, Skeleton, Spinner, TokenLogo } from "../native/ui";
import { isOfficial, OfficialChip, OfficialToken } from "./OfficialToken";

const PAGE = 30;

/** Pages added with Show more, for one sort and search. */
type Extra = { key: string; tokens: LaunchpadToken[]; next: number; done: boolean };

const sameToken = (a: LaunchpadToken, list: LaunchpadToken[]): boolean => list.some((t) => t.address.toLowerCase() === a.address.toLowerCase());

export function TradeScreen(): ReactNode {
  const [sort, setSort] = useState<LaunchpadSort>("new");
  const [q, setQ] = useState("");
  const [data, setData] = useState<{ key: string; res: LaunchpadTokens } | null>(null);
  const [error, setError] = useState<{ key: string; msg: string } | null>(null);
  const [extra, setExtra] = useState<Extra | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<{ key: string; msg: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const query = useDebounced(q.trim(), 300);
  const key = `${sort}|${query}`;
  const now = useNow(15_000);
  const latest = useRef(key);
  latest.current = key;

  // The first page stays live; pages added with Show more are appended as loaded.
  usePoll(async () => {
    const k = key;
    try {
      const res = await api.launchpadTokens({ sort, q: query, limit: PAGE, offset: 0 });
      if (k !== latest.current) return;
      setData({ key: k, res });
      noteEthUsd(res.ethUsd);
      setError(null);
    } catch (e) {
      if (k === latest.current) setError({ key: k, msg: errorMessage(e) });
    }
  }, data ? listPace(data.res.updatedAt) : 15_000, [key, attempt]);

  const current = data && data.key === key ? data.res : null;
  const failed = current === null && error?.key === key ? error.msg : "";
  const loading = current === null && !failed;
  const more = extra && extra.key === key ? extra : null;
  const head = current?.tokens ?? [];
  const tokens = more ? [...head, ...more.tokens.filter((t) => !sameToken(t, head))] : head;
  const hasMore = current !== null && (more ? !more.done : current.total > current.tokens.length);
  const pasted = isAddress(query) && !loading && !tokens.some((t) => t.address.toLowerCase() === query.toLowerCase());

  const retry = (): void => {
    setError(null);
    setAttempt((n) => n + 1);
  };

  const showMore = async (): Promise<void> => {
    if (!current || moreBusy) return;
    const k = key;
    const offset = more ? more.next : current.tokens.length;
    setMoreBusy(true);
    setMoreError(null);
    try {
      const res = await api.launchpadTokens({ sort, q: query, limit: PAGE, offset });
      if (k !== latest.current) return;
      const next = offset + res.tokens.length;
      setExtra((prev) => {
        const base = prev && prev.key === k ? prev.tokens : [];
        return { key: k, tokens: [...base, ...res.tokens.filter((t) => !sameToken(t, base))], next, done: res.tokens.length < PAGE || next >= res.total };
      });
    } catch (e) {
      if (k === latest.current) setMoreError({ key: k, msg: errorMessage(e) });
    } finally {
      setMoreBusy(false);
    }
  };

  return (
    <Screen title="Quantum Trade">
      {!query && <OfficialToken />}
      {!query && <TopByCap />}

      <div className="trade-controls">
        <label className="search">
          {Icon.search}
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, symbol or address" spellCheck={false} autoCapitalize="off" aria-label="Search tokens" />
          {q && <button className="search-clear" onClick={() => setQ("")} aria-label="Clear search">{Icon.close}</button>}
        </label>
        <Segmented
          label="Sort"
          value={sort}
          onChange={setSort}
          options={[{ value: "new", label: "New" }, { value: "top", label: "Top" }, { value: "movers", label: "Movers" }]}
        />
      </div>

      {pasted && (
        <button className="check-row" onClick={() => navigate(`/app/token?address=${query}`)}>
          <Glyph tone="quantum" size={26} />
          <span><b>Run Quantum Check</b><small className="mono">{shortAddr(query)}</small></span>
          {Icon.chevron}
        </button>
      )}

      {failed ? (
        <Empty icon={Icon.refresh} title={failed} action={<button className="btn ghost sm" onClick={retry}>Retry</button>} />
      ) : (
        <ul className="tokens">
          <li className="tokens-head" aria-hidden="true"><span>Token</span><span>Market cap</span><span>1h</span></li>
          {loading && Array.from({ length: 8 }, (_, i) => (
            <li key={i} className="tok skel-row">
              <Skeleton w={40} h={40} r={20} />
              <span className="tok-name"><Skeleton w={110} /><Skeleton w={60} h={11} /></span>
              <Skeleton w={56} />
            </li>
          ))}
          {tokens.map((t) => <TokenRow key={t.address} token={t} now={now} />)}
        </ul>
      )}

      {current && tokens.length === 0 && !pasted && <Empty icon={Icon.search} title={query ? "No tokens match" : "No tokens yet"} />}
      {moreError?.key === key && <p className="msg bad">{moreError.msg}</p>}
      {hasMore && (
        <button className="btn ghost more" onClick={() => void showMore()} disabled={moreBusy} aria-busy={moreBusy}>
          {moreBusy && <Spinner />}Show more
        </button>
      )}
    </Screen>
  );
}

const TOP = 10;

function TopByCap(): ReactNode {
  const { ethUsd } = useStore(market);
  const { currency } = useStore(settings);
  const [top, setTop] = useState<LaunchpadToken[] | null>(null);
  const [pace, setPace] = useState(15_000);

  usePoll(async () => {
    try {
      const res = await api.launchpadTokens({ sort: "top", q: "", limit: TOP });
      setTop(res.tokens.filter((t) => t.marketCapEth !== null).slice(0, TOP));
      setPace(listPace(res.updatedAt));
      noteEthUsd(res.ethUsd);
    } catch {
      setTop((prev) => prev ?? []);
    }
  }, pace, []);

  if (top !== null && top.length === 0) return null;
  return (
    <section className="topcap" aria-label="Top by market cap">
      <div className="topcap-head">
        <b>Top by market cap</b>
        <span className="topcap-live"><i className="live-dot" aria-hidden="true" />Live</span>
      </div>
      <ol className="topcap-row">
        {top === null
          ? Array.from({ length: 4 }, (_, i) => (
              <li key={i} className="topcap-card skel-row">
                <Skeleton w={36} h={36} r={18} />
                <Skeleton w={64} h={12} />
                <Skeleton w={80} h={16} />
              </li>
            ))
          : top.map((t, i) => (
              <li key={t.address}>
                <button className="topcap-card" onClick={() => navigate(`/app/token?address=${t.address}`)}>
                  <span className="topcap-rank mono">{i + 1}</span>
                  <TokenLogo src={logoSrc(t.address, t.logo)} fallback={logoFallback(t.logo)} symbol={t.symbol} size={36} />
                  <span className="topcap-sym mono">{t.symbol}</span>
                  <b className="topcap-cap mono">{money(t.marketCapEth ?? 0, ethUsd, currency)}</b>
                  <small className={`mono ${t.change1h === null ? "" : t.change1h >= 0 ? "up" : "down"}`}>{t.change1h === null ? "-" : fmtPct(t.change1h)}</small>
                </button>
              </li>
            ))}
      </ol>
    </section>
  );
}

function TokenRow({ token: t, now }: { token: LaunchpadToken; now: number }): ReactNode {
  const { ethUsd } = useStore(market);
  const { currency } = useStore(settings);
  const change = t.change1h;
  return (
    <li>
      <button className="tok" onClick={() => navigate(`/app/token?address=${t.address}`)}>
        <TokenLogo src={logoSrc(t.address, t.logo)} fallback={logoFallback(t.logo)} symbol={t.symbol} />
        <span className="tok-name">
          <b>{t.name}{isOfficial(t.address) && <> <OfficialChip /></>}</b>
          <small><span className="mono">{t.symbol}</span> · {t.createdAt ? ago(t.createdAt, now) : "new"}</small>
        </span>
        <span className="tok-cap mono">{t.marketCapEth === null ? "-" : money(t.marketCapEth, ethUsd, currency)}</span>
        <span className={`tok-chg mono ${change === null ? "" : change >= 0 ? "up" : "down"}`}>{change === null ? "-" : fmtPct(change)}</span>
      </button>
    </li>
  );
}
