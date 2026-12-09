import type { ReactNode } from "react";
import { navigate } from "../lib/router";
import { copyText, toast } from "../lib/feedback";
import { connectWallet } from "../lib/session";
import { store, useStore } from "../lib/store";
import { provider, walletError, type Hex } from "../lib/wallet";
import { Icon } from "./icons";
import { Sheet } from "./Sheet";

const helpOpen = store(false);

export async function connectOrHelp(): Promise<Hex | null> {
  if (!provider()) {
    helpOpen.set(true);
    return null;
  }
  try {
    const account = await connectWallet();
    toast("Wallet connected", "ok");
    return account;
  } catch (e) {
    toast(walletError(e), "bad");
    return null;
  }
}

export function ConnectHelpSheet(): ReactNode {
  const open = useStore(helpOpen);
  const close = (): void => helpOpen.set(false);
  const retry = (): void => {
    close();
    if (provider()) void connectOrHelp();
    else toast("No wallet found yet", "info");
  };
  return (
    <Sheet open={open} onClose={close} title="Connect a wallet">
      <p className="sheet-lead">Open Qi Wallet in your wallet app's browser, or in a browser with a wallet extension.</p>
      <div className="stack">
        <button className="btn lg" onClick={() => void copyText(`${window.location.origin}/app`, "App link copied")}>{Icon.link}Copy app link</button>
        <button className="btn ghost lg" onClick={retry}>{Icon.refresh}Try again</button>
        <button className="btn quiet" onClick={() => { close(); navigate("/app/radar"); }}>{Icon.radar}Check an address instead</button>
      </div>
    </Sheet>
  );
}
