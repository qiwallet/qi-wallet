import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, errorMessage, type Leaderboard, type Referral } from "../lib/api";
import { copyText, shareText, toast } from "../lib/feedback";
import { accountStore, joinedStore, pendingInviteCode } from "../lib/state";
import { useStore } from "../lib/store";
import { personalSign, walletError } from "../lib/wallet";
import { connectOrHelp } from "../native/Connect";
import { Icon } from "../native/icons";
import { Sheet } from "../native/Sheet";
import { Skeleton, Spinner } from "../native/ui";

/** Must match claimMessage in apps/api/src/referral.ts, or the claim signature is refused. */
const claimMessage = (code: string): string => `Join Quantum Invite on Qi Wallet with code ${code}`;

export function InviteCard(): ReactNode {
  const account = useStore(accountStore);
  const joined = useStore(joinedStore);
  const [ref, setRef] = useState<Referral | null>(null);
  const [failed, setFailed] = useState(false);
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const [joining, setJoining] = useState(false);
  const [creating, setCreating] = useState(false);
  const pending = pendingInviteCode();

  useEffect(() => {
    setRef(null);
    setFailed(false);
    if (!account) return;
    let alive = true;
    api.referral(account).then((r) => { if (alive) setRef(r); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [account]);

  useEffect(() => {
    if (!boardOpen) return;
    api.referralLeaderboard().then(setBoard).catch(() => setBoard({ entries: [] }));
  }, [boardOpen]);

  const link = ref?.code ? `${window.location.origin}/?ref=${encodeURIComponent(ref.code)}` : "";
  const canJoin = account !== null && pending !== null && joined !== `${pending}:${account}` && ref !== null && pending !== ref.code;

  // The lookup never creates a code; this is the one deliberate step that does.
  const create = async (): Promise<void> => {
    if (!account) return;
    setCreating(true);
    try {
      const r = await api.referralRegister(account);
      if (accountStore.get() === account) setRef(r);
    } catch (e) {
      toast(errorMessage(e), "bad");
    } finally {
      setCreating(false);
    }
  };

  const join = async (): Promise<void> => {
    if (!account || !pending) return;
    setJoining(true);
    try {
      const signature = await personalSign(account, claimMessage(pending));
      await api.referralClaim({ code: pending, address: account, signature });
      joinedStore.set(`${pending}:${account}`);
      toast("You joined Quantum Invite", "ok");
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.code === "error_already_claimed") joinedStore.set(`${pending}:${account}`);
        toast(errorMessage(e), "bad");
      } else toast(walletError(e), "bad");
    } finally {
      setJoining(false);
    }
  };

  return (
    <section className="card invite">
      <div className="invite-head">
        <span className="card-icon">{Icon.gift}</span>
        <div>
          <b>Quantum Invite</b>
          <small>Invite friends to Qi Wallet</small>
        </div>
        {account && <button className="link-btn" onClick={() => setBoardOpen(true)}>{Icon.podium}Leaderboard</button>}
      </div>
      {!account && <button className="btn ghost" onClick={() => void connectOrHelp()}>Connect to get your link</button>}
      {account && !ref && !failed && <Skeleton h={44} r={14} />}
      {account && failed && <p className="msg">Invite link unavailable right now</p>}
      {ref && (
        <>
          <div className="invite-stats">
            <div><b className="mono">{ref.invited}</b><small>Invited</small></div>
            <div><b className="mono">{ref.rank === null ? "-" : `#${ref.rank}`}</b><small>Rank</small></div>
            <div><b className="mono">{ref.total}</b><small>Inviters</small></div>
          </div>
          {ref.code ? (
            <>
              <div className="invite-link mono">{link.replace(/^https?:\/\//, "")}</div>
              <div className="row-actions">
                <button className="btn" onClick={() => void copyText(link, "Invite link copied")}>{Icon.copy}Copy link</button>
                <button className="btn ghost" onClick={() => void shareText({ title: "Qi Wallet", text: "Join me on Qi Wallet", url: link })}>{Icon.share}Share</button>
              </div>
            </>
          ) : (
            <button className="btn" onClick={() => void create()} disabled={creating}>
              {creating ? <Spinner /> : Icon.gift}
              Create invite link
            </button>
          )}
        </>
      )}
      {canJoin && (
        <button className="btn ghost join" onClick={() => void join()} disabled={joining}>
          {joining ? <Spinner /> : Icon.check}
          Join Quantum Invite
        </button>
      )}
      <Sheet open={boardOpen} onClose={() => setBoardOpen(false)} title="Leaderboard">
        {!board && <div className="stack">{[0, 1, 2, 3].map((i) => <Skeleton key={i} h={48} r={14} />)}</div>}
        {board && board.entries.length === 0 && <p className="msg">No invites yet</p>}
        {board && board.entries.length > 0 && (
          <ol className="board">
            {board.entries.map((row, i) => (
              <li key={row.code} className={ref?.code === row.code ? "me" : ""}>
                <span className="board-rank mono">{i + 1}</span>
                <span className="mono">{row.code}</span>
                {ref?.code === row.code && <span className="tag accent">You</span>}
                <b className="mono">{row.invited}</b>
              </li>
            ))}
          </ol>
        )}
      </Sheet>
    </section>
  );
}
