import { useState, type ReactNode } from "react";
import { fmtEth, shortAddr, shortHash } from "../lib/format";
import { ACTION } from "../lib/quantum";
import { verifyMessage, verifySpend, type Verification } from "../lib/verify";
import { txUrl, type Hex } from "../lib/wallet";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Glyph, Spinner } from "../native/ui";

type Props = { back: () => void; backLabel: string; tx: string };

/** A Quantum Transfer on chain 4663, withdrawn with both keys on 2026-12-19. */
const EXAMPLE = "0x04d78e72b4d366203cf1c450d73159f49082efb0569303ff6884c975be03dd42";
const HASH = /^0x[0-9a-fA-F]{64}$/;
const ACTIONS: Record<number, string> = { [ACTION.toVault]: "Transfer to a vault", [ACTION.withdraw]: "Withdrawal", [ACTION.cancelExit]: "Exit cancelled", [ACTION.rotate]: "Key rotation" };

export function VerifyScreen({ back, backLabel, tx }: Props): ReactNode {
  const [hash, setHash] = useState(tx);
  const [result, setResult] = useState<Verification | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = hash.trim();

  const run = async (flip: number | null): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      setResult(await verifySpend(target as Hex, flip));
    } catch (e) {
      setResult(null);
      setError(verifyMessage(e) ?? "Could not read the network");
    } finally {
      setBusy(false);
    }
  };

  const r = result;
  const steps: [string, ReactNode][] = r
    ? [
        ["Found on chain 4663", <a href={txUrl(target as Hex)} target="_blank" rel="noopener noreferrer">Block {r.block.toLocaleString("en-US")}{Icon.external}</a>],
        ["Signed request", <>{ACTIONS[r.action] ?? `Action ${r.action}`}{r.amount > 0n ? `, ${fmtEth(r.amount, 8)} ETH to ${shortAddr(r.to)}` : ""}</>],
        ["Vault and nonce", <>{shortAddr(r.owner)}, spend #{r.nonce.toString()}</>],
        ["Quantum Key in force", <span className="mono">{shortHash(r.publicKey)}</span>],
        ["Message rebuilt here", <span className="mono">{shortHash(r.message)}</span>],
        ["Signature", `${r.signatureBytes.toLocaleString("en-US")} bytes of hashes${r.flipped !== null ? `, bit ${r.flipped} flipped` : ""}`],
      ]
    : [];

  return (
    <Screen title="Verify Receipt" back={back} backLabel={backLabel}>
      <section className="vault">
        <div className="vault-head">
          <Glyph tone="quantum" size={30} />
          <div>
            <b className="display">Check a Quantum Transfer yourself</b>
            <small>Chain data in, leanSPHINCS check on this device</small>
          </div>
        </div>
        <div className="addr-input">
          <input className="mono" value={hash} onChange={(e) => { setHash(e.target.value); setResult(null); }} placeholder="Transaction hash 0x..." spellCheck={false} autoCapitalize="off" aria-label="Transaction hash" />
        </div>
        {!hash && <button className="link-btn" onClick={() => setHash(EXAMPLE)}>Use a real transfer</button>}
        {hash && !HASH.test(target) && <p className="msg bad">That is not a transaction hash</p>}
        {error && <p className="msg bad">{error}</p>}
        <button className="btn lg" onClick={() => void run(null)} disabled={busy || !HASH.test(target)}>{busy ? <Spinner /> : Icon.shield}Verify</button>
      </section>

      {r && (
        <section className={`verify-result ${r.valid ? "ok" : "bad"}`} aria-live="polite">
          <ol className="verify-steps">
            {steps.map(([k, v], i) => (
              <li key={k} style={{ ["--i" as string]: i }}><span className="verify-tick">{Icon.check}</span><span className="rc-k">{k}</span><b>{v}</b></li>
            ))}
          </ol>
          <div className="verify-verdict">
            <b className="display">{r.valid ? "Signature valid" : "Signature refused"}</b>
            <small>Checked on this device in {r.ms < 1 ? "<1" : Math.round(r.ms)} ms</small>
          </div>
          {r.flipped === null
            ? <button className="btn quiet" onClick={() => void run(Math.floor(Math.random() * r.signatureBytes * 8))} disabled={busy}>Flip one bit and check again</button>
            : <button className="btn quiet" onClick={() => void run(null)} disabled={busy}>Check the original again</button>}
        </section>
      )}
    </Screen>
  );
}
