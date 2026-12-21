import { useEffect, type ReactNode } from "react";
import { seedStore } from "../lib/keystore";
import { navigate } from "../lib/router";
import { refreshOwnRadar } from "../lib/session";
import { accountStore, ownRadarStore } from "../lib/state";
import { useStore } from "../lib/store";
import { connectOrHelp } from "../native/Connect";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Chip, Section, Spinner } from "../native/ui";
import { ROADMAP, ROADMAP_STATE } from "../lib/roadmap";
import { QDayDrill } from "./QDayDrill";

type Props = { back: () => void; backLabel: string };

type Step = { title: string; text: string; state: "done" | "todo" | "soon" | "planned"; chip: ReactNode; action?: { label: string; run: () => void } };

export function UpgradeScreen({ back, backLabel }: Props): ReactNode {
  const account = useStore(accountStore);
  const radar = useStore(ownRadarStore);
  const seed = useStore(seedStore);

  useEffect(() => {
    if (account) void refreshOwnRadar();
  }, [account]);

  const report = radar && radar.address === account ? radar.data : null;
  const checking = account !== null && (radar === null || radar.address !== account);
  const exposed = report ? report.chains.some((c) => c.publicKeyExposed === true) : null;

  const steps: Step[] = [
    {
      title: "Check exposure",
      text: exposed === null ? "See whether past transactions made your public key visible." : exposed ? "Your public key is visible on chain. Funds that stay here rely on today's signatures." : "Your public key has not been exposed by a transaction yet.",
      state: report ? "done" : "todo",
      chip: !account ? <Chip tone="muted">No wallet</Chip> : checking ? <Spinner /> : exposed === null ? <Chip tone="muted">Unknown</Chip> : <Chip tone={exposed ? "warn" : "accent"}>{exposed ? "Exposed" : "Not exposed"}</Chip>,
      action: account ? { label: "Open report", run: () => navigate(`/app/radar?address=${account}`) } : { label: "Connect wallet", run: () => void connectOrHelp() },
    },
    {
      title: "Quantum Keys",
      text: "A hash-based key made on this device. Its signatures do not rely on the math a quantum computer attacks.",
      state: seed ? "done" : "todo",
      chip: seed ? <Chip tone={seed.backedUp ? "accent" : "warn"}>{seed.backedUp ? "Ready" : "Back up"}</Chip> : <Chip tone="muted">Not set up</Chip>,
      action: { label: seed ? "Manage" : "Set up", run: () => navigate("/app/keys") },
    },
    {
      title: "Quantum Vault",
      text: "A vault where every transfer needs your wallet and your Quantum Key. Up to 0.05 ETH per vault.",
      state: "todo",
      chip: <Chip tone="accent">Open</Chip>,
      action: { label: "Go to vault", run: () => navigate("/app/quantum") },
    },
    {
      title: "Qi account",
      text: "A smart account that adds a hash-based key to the same address without moving funds: the Quantum Switch. It follows the network roadmap below.",
      state: "planned",
      chip: <Chip tone="muted">Planned</Chip>,
    },
  ];

  const done = steps.filter((s) => s.state === "done").length;

  return (
    <Screen title="Quantum Upgrade" back={back} backLabel={backLabel}>
      <section className="upgrade-hero">
        <div className="upgrade-ring" style={{ ["--p" as string]: done / steps.length }} aria-label={`${done} of ${steps.length} steps done`}>
          <b className="display">{done}</b>
          <small>of {steps.length}</small>
        </div>
        <div>
          <b className="display">From today's keys to Q-Day</b>
          <p>Four steps toward signatures built to outlast Q-Day.</p>
        </div>
      </section>

      <ol className="upgrade-path">
        {steps.map((s, i) => (
          <li key={s.title} className={`upgrade-step is-${s.state}`} style={{ ["--i" as string]: i }}>
            <span className="upgrade-dot" aria-hidden="true">{s.state === "done" ? Icon.check : i + 1}</span>
            <div className="upgrade-body">
              <div className="upgrade-head">
                <b>{s.title}</b>
                {s.chip}
              </div>
              <p>{s.text}</p>
              {s.action && <button className="btn quiet sm" onClick={s.action.run}>{s.action.label}{Icon.chevron}</button>}
            </div>
          </li>
        ))}
      </ol>

      {account && (
        <Section title="Q-Day Drill">
          <QDayDrill account={account} />
        </Section>
      )}

      <Section title="Network roadmap">
        <ol className="roadmap">
          {ROADMAP.map((r) => (
            <li key={r.title}>
              <div className="roadmap-top">
                <b>{r.title}</b>
                <Chip tone={r.state === "live" ? "accent" : "muted"}>{ROADMAP_STATE[r.state]}</Chip>
              </div>
              <small className="rc-k">{new Date(r.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}</small>
              <p>{r.text}</p>
            </li>
          ))}
        </ol>
      </Section>
    </Screen>
  );
}
