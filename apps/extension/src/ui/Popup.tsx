import { useCallback, useEffect, useState, type ReactNode } from "react";
import { copyText } from "../../../web/src/lib/feedback";
import { fmtEth, fmtUnits, money, shortAddr } from "../../../web/src/lib/format";
import { Icon } from "../../../web/src/native/icons";
import { Identicon } from "../../../web/src/native/Identicon";
import { Empty, Row, Skeleton, TokenLogo } from "../../../web/src/native/ui";
import { API_ORIGIN, chainName, MAINNET } from "../shared/config";
import type { Snapshot } from "../shared/protocol";
import { call } from "./client";
import { ethPrice, loadAssets, type Asset } from "./data";
import { Activity, Receive, Send } from "./Money";
import { Backup, Settings } from "./Settings";

type View = "wallet" | "send" | "receive" | "activity" | "settings" | "backup";

const open = (path: string): void => void chrome.tabs.create({ url: `${API_ORIGIN}${path}` });

export function Popup({ state, address }: { state: Snapshot; address: string }): ReactNode {
  const { chainId, shield } = state;
  const [view, setView] = useState<View>("wallet");
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const home = (): void => setView("wallet");

  const load = useCallback((): (() => void) => {
    let live = true;
    setFailed(false);
    setAssets(null);
    loadAssets(address, chainId).then((a) => live && setAssets(a), () => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [address, chainId]);

  useEffect(() => load(), [load]);
  useEffect(() => void ethPrice().then(setPrice, () => undefined), []);

  if (view === "send" && assets) return <Send address={address} assets={assets} back={home} />;
  if (view === "receive") return <Receive address={address} chainId={chainId} back={home} />;
  if (view === "activity") return <Activity history={state.history} back={home} />;
  if (view === "settings") return <Settings state={state} back={home} backup={() => setView("backup")} />;
  if (view === "backup") return <Backup kind={state.kind} back={() => setView("settings")} />;

  const eth = assets?.[0]?.balance ?? null;
  return (
    <>
      <header className="top">
        <button className="account" onClick={() => void copyText(address, "Address copied")}><Identicon address={address} size={34} /><span className="mono">{shortAddr(address)}</span>{Icon.copy}</button>
        <span className="top-actions">
          <button className="icon-btn" onClick={() => void call("lock", null)} aria-label="Lock">{Icon.lock}</button>
          <button className="icon-btn" onClick={() => setView("settings")} aria-label="Settings">{Icon.settings}</button>
        </span>
      </header>
      <div className="body stack">
        <section className="balance">
          <span className="field-label">{chainName(chainId)}</span>
          {eth === null ? <Skeleton w={170} h={40} /> : <b className="display mono">{fmtEth(eth)} <small>ETH</small></b>}
          {eth !== null && price !== null && chainId === MAINNET && <span className="muted mono">{money(Number(eth) / 1e18, price, "USD")}</span>}
          <span className={`shield-line ${shield ? "on" : ""}`}>{Icon.shield}{shield ? "Quantum Shield is on" : "Quantum Shield is off"}</span>
        </section>
        <div className="quick">
          <button onClick={() => setView("send")} disabled={!assets}>{Icon.share}Send</button>
          <button onClick={() => setView("receive")}>{Icon.receive}Receive</button>
          <button onClick={() => open("/app/trade")}>{Icon.trade}Trade</button>
          <button onClick={() => setView("activity")}>{Icon.feed}Activity</button>
        </div>
        {failed ? (
          <Empty icon={Icon.refresh} title="Balances could not be read" action={<button className="btn ghost sm" onClick={() => load()}>Try again</button>} />
        ) : (
          <div className="list">
            {assets === null && [0, 1, 2].map((i) => <div key={i} className="row"><Skeleton w={34} h={34} r={17} /><Skeleton w={110} /></div>)}
            {assets?.slice(1).map((a) => <Row key={a.address} icon={<TokenLogo src={a.logo} symbol={a.symbol} size={34} />} label={a.symbol} sub={a.name} value={<span className="mono">{fmtUnits(a.balance, a.decimals, 4)}</span>} />)}
          </div>
        )}
      </div>
    </>
  );
}
