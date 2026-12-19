import { StrictMode, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "../../../web/src/styles/tokens.css";
import "../../../web/src/styles/base.css";
import "../../../web/src/native/native.css";
import "../../../web/src/app/app.css";
import "./ui.css";
import { useStore } from "../../../web/src/lib/store";
import { Toasts } from "../../../web/src/native/Toasts";
import { Approve } from "./Approve";
import { listen, snapshot } from "./client";
import { Popup } from "./Popup";
import { Setup } from "./Setup";
import { Unlock } from "./Unlock";

const view = new URLSearchParams(window.location.search).get("view") ?? "popup";
document.documentElement.classList.add("xt", `xt-${view}`);
listen();

/** A popup closes as soon as it loses focus, so setup runs in a tab of its own. */
function ToSetup(): null {
  useEffect(() => {
    void chrome.tabs.create({ url: chrome.runtime.getURL("index.html?view=setup") }).then(() => window.close());
  }, []);
  return null;
}

function Root(): ReactNode {
  const state = useStore(snapshot);
  if (view === "setup") return <Setup />;
  if (!state) return null;
  if (view === "approve") return <Approve state={state} closes />;
  if (!state.address) return <ToSetup />;
  if (state.pending.length > 0) return <Approve state={state} closes={false} />;
  if (state.locked) return <Unlock />;
  return <Popup state={state} address={state.address} />;
}

createRoot(document.getElementById("root")!).render(<StrictMode><Root /><Toasts /></StrictMode>);
