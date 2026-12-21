import { useEffect, useState, type ReactNode } from "react";
import { chainRead } from "../lib/chain";
import { fmtEth } from "../lib/format";
import { QUANTUM_VAULT, readVault } from "../lib/quantum";
import { navigate } from "../lib/router";
import type { Hex } from "../lib/wallet";
import { Icon } from "../native/icons";
import { Spinner } from "../native/ui";

type Drill = { wallet: bigint; exposed: boolean; vault: bigint };

/** Reads the account as it stands now and plays out a key-recovery attack against it. ETH only. */
export function QDayDrill({ account }: { account: Hex }): ReactNode {
  const [drill, setDrill] = useState<Drill | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setDrill(null);
    setFailed(false);
    const big = async (method: string, params: unknown[]): Promise<bigint> => BigInt((await chainRead(method, params)) as Hex);
    Promise.all([big("eth_getBalance", [account, "latest"]), big("eth_getTransactionCount", [account, "latest"]), QUANTUM_VAULT.address ? readVault(account) : null])
      .then(([wallet, sent, vault]) => live && setDrill({ wallet, exposed: sent > 0n, vault: vault?.exists ? vault.balance : 0n }))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [account]);

  if (failed) return <p className="msg bad">Could not read the network</p>;
  if (!drill) return <div className="quote loading"><Spinner />Reading your account</div>;
  const total = drill.wallet + drill.vault;
  const share = total === 0n ? 0 : Number((drill.vault * 1000n) / total) / 10;
  return (
    <section className="drill" aria-label="Q-Day Drill">
      <div className="drill-head">
        <span className="rc-k">Q-Day Drill</span>
        <b className="display">{share.toFixed(share > 0 && share < 10 ? 1 : 0)}%</b>
        <small>of your ETH needs a hash-based signature to move</small>
      </div>
      <div className="drill-bar" style={{ ["--p" as string]: share / 100 }} aria-hidden="true"><i /></div>
      <ol className="drill-rows">
        <li className={drill.exposed ? "one" : "zero"}>
          <b>Wallet</b>
          <span className="mono">{fmtEth(drill.wallet, 6)} ETH</span>
          <p>{drill.exposed ? "Your public key is on chain. A key-recovery attack derives the private key from it and moves this." : "Your public key is not on chain yet. Your first send publishes it."}</p>
        </li>
        <li className="two">
          <b>Quantum Vault</b>
          <span className="mono">{fmtEth(drill.vault, 6)} ETH</span>
          <p>A transfer also needs your Quantum Key. The one path without it, the classical exit, waits 7 days and your Quantum Key can cancel it.</p>
        </li>
      </ol>
      {drill.vault === 0n && drill.wallet > 0n && <button className="btn quiet sm" onClick={() => navigate("/app/quantum")}>Open your vault{Icon.chevron}</button>}
    </section>
  );
}
