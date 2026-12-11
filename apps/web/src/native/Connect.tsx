import type { ReactNode } from "react";
import { navigate } from "../lib/router";
import { copyText, toast } from "../lib/feedback";
import { connectWallet } from "../lib/session";
import { store, useStore } from "../lib/store";
import { LOCAL_WALLET_ID, localRecord } from "../lib/localwallet";
import { detectedWallets, isLocalChosen, provider, walletError, type Hex } from "../lib/wallet";
import { Identicon } from "./Identicon";
import { Icon } from "./icons";
import { QrCode } from "./QrCode";
import { Sheet } from "./Sheet";

const pickerOpen = store(false);

const isPhone = (): boolean =>
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

const appUrl = (): string => `${window.location.origin}/app`;

/**
 * Wallet apps that open a page in their own browser from a link. Formats come from each wallet's
 * developer docs (checked 2026-12-11). Names only, never logos.
 */
const APP_WALLETS: { id: string; name: string; link: (url: string) => string }[] = [
  { id: "metamask", name: "MetaMask", link: (u) => `https://link.metamask.io/dapp/${u.replace(/^https?:\/\//, "")}` },
  { id: "trust", name: "Trust Wallet", link: (u) => `https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(u)}` },
  { id: "coinbase", name: "Coinbase Wallet", link: (u) => `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(u)}` },
  { id: "okx", name: "OKX Wallet", link: (u) => `okx://wallet/dapp/url?dappUrl=${encodeURIComponent(u)}` },
];

async function connectWith(walletId?: string): Promise<Hex | null> {
  try {
    const account = await connectWallet(walletId);
    toast("Wallet connected", "ok");
    return account;
  } catch (e) {
    toast(walletError(e), "bad");
    return null;
  }
}

/** Connects at once inside a wallet app's own browser; everywhere else opens the wallet picker. */
export async function connectOrHelp(): Promise<Hex | null> {
  if (isPhone() && !isLocalChosen() && detectedWallets.get().length === 1 && provider()) return connectWith();
  pickerOpen.set(true);
  return null;
}

const Letter = ({ name }: { name: string }): ReactNode => <span className="wallet-letter" aria-hidden>{name.slice(0, 1).toUpperCase()}</span>;

export function ConnectHelpSheet(): ReactNode {
  const open = useStore(pickerOpen);
  const detected = useStore(detectedWallets);
  const local = useStore(localRecord);
  const go = (path: "/app/create" | "/app/import"): void => {
    close();
    navigate(path);
  };
  const close = (): void => pickerOpen.set(false);
  const pick = (walletId?: string): void => {
    close();
    void connectWith(walletId);
  };
  const phone = open && isPhone();
  const legacy = open && detected.length === 0 && window.ethereum !== undefined;
  return (
    <Sheet open={open} onClose={close} title="Connect a wallet">
      <div className="connect-group">
        <h3 className="connect-h">Qi Wallet on this device</h3>
        <div className="list">
          {local && (
            <button className="row" onClick={() => pick(LOCAL_WALLET_ID)}>
              <span className="row-icon"><Identicon address={local.address} size={30} /></span>
              <span className="row-text"><span className="row-label">Qi Wallet</span><span className="row-sub mono">{local.address.slice(0, 8)}…{local.address.slice(-6)}</span></span>
              <span className="row-chev">{Icon.chevron}</span>
            </button>
          )}
          {!local && (
            <button className="row" onClick={() => go("/app/create")}>
              <span className="row-icon">{Icon.plus}</span>
              <span className="row-text"><span className="row-label">Create a new wallet</span><span className="row-sub">12 words, sealed on this device</span></span>
              <span className="row-chev">{Icon.chevron}</span>
            </button>
          )}
          <button className="row" onClick={() => go("/app/import")}>
            <span className="row-icon">{Icon.download}</span>
            <span className="row-text"><span className="row-label">{local ? "Import another wallet" : "Import a wallet"}</span><span className="row-sub">Recovery phrase, private key or backup file</span></span>
            <span className="row-chev">{Icon.chevron}</span>
          </button>
        </div>
      </div>
      {(detected.length > 0 || legacy) && (
        <div className="connect-group">
          <h3 className="connect-h">In this browser</h3>
          <div className="list">
            {detected.map((w) => (
              <button key={w.id} className="row" onClick={() => pick(w.id)}>
                <span className="row-icon"><Letter name={w.name} /></span>
                <span className="row-text"><span className="row-label">{w.name}</span></span>
                <span className="row-chev">{Icon.chevron}</span>
              </button>
            ))}
            {legacy && (
              <button className="row" onClick={() => pick()}>
                <span className="row-icon">{Icon.wallet}</span>
                <span className="row-text"><span className="row-label">Browser wallet</span></span>
                <span className="row-chev">{Icon.chevron}</span>
              </button>
            )}
          </div>
        </div>
      )}
      {phone ? (
        <div className="connect-group">
          <h3 className="connect-h">Open in a wallet app</h3>
          <div className="list">
            {APP_WALLETS.map((w) => (
              <a key={w.id} className="row" href={w.link(appUrl())} rel="noopener noreferrer" onClick={close}>
                <span className="row-icon"><Letter name={w.name} /></span>
                <span className="row-text"><span className="row-label">{w.name}</span></span>
                <span className="row-chev">{Icon.external}</span>
              </a>
            ))}
          </div>
        </div>
      ) : (
        <div className="connect-group">
          <h3 className="connect-h">On your phone</h3>
          <div className="connect-qr">
            <QrCode value={appUrl()} label="Qi Wallet app link" />
            <p className="sheet-lead">Scan with your wallet app's scanner to open Qi Wallet in its browser.</p>
          </div>
        </div>
      )}
      <div className="stack">
        <button className="btn ghost lg" onClick={() => void copyText(appUrl(), "App link copied")}>{Icon.link}Copy app link</button>
        <button className="btn quiet" onClick={() => { close(); navigate("/app/radar"); }}>{Icon.radar}Check an address instead</button>
      </div>
    </Sheet>
  );
}
