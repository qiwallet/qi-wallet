import { useState, type ReactNode } from "react";
import { version } from "../../package.json";
import { copyText, toast } from "../lib/feedback";
import { when } from "../lib/format";
import { installState, promptInstall } from "../lib/install";
import { createPasskey, passkeySupported, verifyPasskey } from "../lib/passkey";
import { navigate } from "../lib/router";
import { disconnectWallet } from "../lib/session";
import { seedStore } from "../lib/keystore";
import { accountStore, addressBook, passkeyStore, resetAppData, setSetting, settings, type AutoLock } from "../lib/state";
import { shieldOn } from "../app/shield";
import { useStore } from "../lib/store";
import { CHAIN } from "../lib/wallet";
import { connectOrHelp } from "./Connect";
import { HoldButton } from "./HoldButton";
import { LocalWalletRows } from "./LocalWalletSettings";
import { localRecord } from "../lib/localwallet";
import { Identicon } from "./Identicon";
import { Icon } from "./icons";
import { Screen } from "./Screen";
import { Sheet } from "./Sheet";
import { Chip, GroupedAddress, Row, Section, Segmented, Spinner, Switch } from "./ui";

type SheetName = "passkey" | "network" | "install" | "reset" | null;

const LEGAL: { path: string; label: string }[] = [
  { path: "/legal/terms", label: "Terms of use" },
  { path: "/legal/privacy", label: "Privacy" },
  { path: "/legal/cookies", label: "Cookies" },
  { path: "/legal/risk", label: "Risk" },
];

export function SettingsScreen(): ReactNode {
  const account = useStore(accountStore);
  const passkey = useStore(passkeyStore);
  const book = useStore(addressBook);
  const install = useStore(installState);
  const seed = useStore(seedStore);
  const guarded = useStore(shieldOn);
  const local = useStore(localRecord);
  const { holdToSign, hideBalances, currency, appLock, autoLockMinutes } = useStore(settings);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [busy, setBusy] = useState(false);

  const addPasskey = async (): Promise<void> => {
    if (!passkeySupported()) {
      toast("Passkeys are not available in this browser", "bad");
      return;
    }
    setBusy(true);
    try {
      passkeyStore.set(await createPasskey());
      toast("Passkey added", "ok");
    } catch {
      toast("Passkey not created", "bad");
    } finally {
      setBusy(false);
    }
  };

  const testPasskey = async (): Promise<boolean> => {
    if (!passkey) return false;
    setBusy(true);
    try {
      return await verifyPasskey(passkey);
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  };

  const toggleLock = async (on: boolean): Promise<void> => {
    if (!on) {
      setSetting("appLock", false);
      return;
    }
    if (!passkey) {
      setSheet("passkey");
      return;
    }
    if (await testPasskey()) setSetting("appLock", true);
    else toast("Passkey check failed", "bad");
  };

  const removePasskey = (): void => {
    passkeyStore.set(null);
    setSetting("appLock", false);
    setSheet(null);
    toast("Passkey removed", "info");
  };

  const doInstall = async (): Promise<void> => {
    if (install.prompt) await promptInstall();
    else setSheet("install");
  };

  return (
    <Screen title="Settings">
      <Section title="Wallet">
        {account ? (
          <div className="list">
            <div className="row me-row">
              <span className="row-icon"><Identicon address={account} size={36} /></span>
              <GroupedAddress address={account} />
            </div>
            <Row icon={Icon.copy} label="Copy address" onClick={() => void copyText(account, "Address copied")} chevron={false} />
            <Row icon={Icon.logout} label="Disconnect" onClick={() => void disconnectWallet()} chevron={false} />
          </div>
        ) : (
          <button className="btn lg" onClick={() => void connectOrHelp()}>{Icon.wallet}Connect wallet</button>
        )}
        <LocalWalletRows />
      </Section>

      <Section title="Security">
        <div className="list">
          <Row
            icon={Icon.passkey}
            label="Passkey"
            value={busy ? <Spinner /> : passkey ? <Chip tone="accent">On</Chip> : "Set up"}
            onClick={() => (passkey ? setSheet("passkey") : void addPasskey())}
          />
          <Row
            icon={Icon.lock}
            label="App Lock"
            sub={passkey ? undefined : "Needs a passkey"}
            value={<Switch label="App Lock" checked={appLock && passkey !== null} onChange={(v) => void toggleLock(v)} disabled={busy} />}
          />
          {((appLock && passkey) || local) && (
            <div className="row">
              <span className="row-icon">{Icon.hold}</span>
              <span className="row-text"><span className="row-label">Auto-lock</span></span>
              <Segmented<AutoLock>
                label="Auto-lock"
                value={autoLockMinutes}
                onChange={(v) => setSetting("autoLockMinutes", v)}
                options={[{ value: 1, label: "1 min" }, { value: 5, label: "5 min" }, { value: 15, label: "15 min" }]}
              />
            </div>
          )}
          <Row icon={Icon.hold} label="Hold to sign" value={<Switch label="Hold to sign" checked={holdToSign} onChange={(v) => setSetting("holdToSign", v)} />} />
          <Row icon={Icon.eyeOff} label="Hide balances" value={<Switch label="Hide balances" checked={hideBalances} onChange={(v) => setSetting("hideBalances", v)} />} />
          <Row icon={Icon.shield} label="Quantum Shield" value={<Switch label="Quantum Shield" checked={guarded} onChange={(v) => shieldOn.set(v)} />} />
          <Row icon={Icon.quantum} label="Quantum Upgrade" onClick={() => navigate("/app/upgrade")} />
          <Row icon={Icon.key} label="Quantum Keys" value={seed ? <Chip tone="accent">Ready</Chip> : "Set up"} onClick={() => navigate("/app/keys")} />
          <Row icon={Icon.second} label="Second Key" value={<Chip tone="muted">Planned</Chip>} />
          <Row icon={Icon.book} label="Address book" value={book.length > 0 ? String(book.length) : undefined} onClick={() => navigate("/app/address-book")} />
          <Row icon={Icon.search} label="Read a request" onClick={() => navigate("/app/shield")} />
        </div>
      </Section>

      <Section title="Qi Mind">
        <div className="list">
          <Row icon={Icon.mind} label="Ask Qi Mind" sub="Addresses, tokens and signing requests" onClick={() => navigate("/app/mind")} />
        </div>
      </Section>

      <Section title="App">
        <div className="list">
          <div className="row">
            <span className="row-icon">{Icon.currency}</span>
            <span className="row-text"><span className="row-label">Display currency</span></span>
            <Segmented label="Display currency" value={currency} onChange={(v) => setSetting("currency", v)} options={[{ value: "USD", label: "USD" }, { value: "ETH", label: "ETH" }]} />
          </div>
          <Row icon={Icon.network} label="Network" onClick={() => setSheet("network")} />
          <Row
            icon={Icon.download}
            label="Install app"
            value={install.installed ? <Chip tone="accent">Installed</Chip> : undefined}
            onClick={install.installed ? undefined : () => void doInstall()}
          />
        </div>
      </Section>

      <Section title="Legal">
        <div className="list">
          {LEGAL.map((l) => <Row key={l.path} icon={Icon.doc} label={l.label} onClick={() => navigate(l.path)} />)}
        </div>
      </Section>

      <Section title="About">
        <div className="list">
          <Row icon={Icon.info} label="Version" value={<span className="mono">{version}</span>} />
          <Row icon={Icon.home} label="Website" onClick={() => navigate("/")} />
          <Row icon={Icon.trash} label={<span className="danger-text">Reset app data</span>} onClick={() => setSheet("reset")} chevron={false} />
        </div>
      </Section>

      <Sheet open={sheet === "passkey"} onClose={() => setSheet(null)} title="Passkey">
        {passkey ? (
          <div className="stack">
            <div className="list">
              <Row icon={Icon.passkey} label="Added" value={when(passkey.createdAt)} />
            </div>
            <button
              className="btn"
              disabled={busy}
              onClick={() => void testPasskey().then((ok) => toast(ok ? "Passkey verified" : "Passkey check failed", ok ? "ok" : "bad"))}
            >
              {busy ? <Spinner /> : Icon.check}Test passkey
            </button>
            <button className="btn quiet danger-text" onClick={removePasskey}>{Icon.trash}Remove passkey</button>
          </div>
        ) : (
          <div className="stack">
            <p className="sheet-lead">App Lock opens with a passkey on this device.</p>
            <button className="btn lg" disabled={busy} onClick={() => void addPasskey().then(() => setSheet(null))}>
              {busy ? <Spinner /> : Icon.passkey}Add passkey
            </button>
          </div>
        )}
      </Sheet>

      <Sheet open={sheet === "network"} onClose={() => setSheet(null)} title="Network">
        <div className="list">
          <Row icon={Icon.network} label="Network ID" value={<span className="mono">{CHAIN.id}</span>} />
          <Row icon={Icon.currency} label="Gas token" value="ETH" />
          <Row icon={Icon.link} label="RPC" value="Copy" onClick={() => void copyText(CHAIN.rpc, "RPC copied")} chevron={false} />
          <a className="row" href={CHAIN.explorer} target="_blank" rel="noopener noreferrer">
            <span className="row-icon">{Icon.search}</span>
            <span className="row-text"><span className="row-label">Explorer</span></span>
            <span className="row-value">{Icon.external}</span>
          </a>
        </div>
      </Sheet>

      <Sheet open={sheet === "install"} onClose={() => setSheet(null)} title="Install app">
        <ol className="steps">
          <li><span className="mono">1</span>Open the browser menu or the share button</li>
          <li><span className="mono">2</span>Choose Add to Home Screen</li>
          <li><span className="mono">3</span>Open Qi Wallet from your home screen</li>
        </ol>
      </Sheet>

      <Sheet open={sheet === "reset"} onClose={() => setSheet(null)} title="Reset app data">
        <div className="stack">
          <p className="sheet-lead">Settings, contacts, activity, the wallet and the quantum key on this device are erased.</p>
          <HoldButton label="Reset" tone="danger" onConfirm={() => void resetAppData().then(() => window.location.assign("/app"))} />
          <button className="btn quiet" onClick={() => setSheet(null)}>Cancel</button>
        </div>
      </Sheet>
    </Screen>
  );
}
