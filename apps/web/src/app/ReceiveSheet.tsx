import { useState, type ReactNode } from "react";
import { copyText, shareText } from "../lib/feedback";
import { record, type ReceiveItem } from "../lib/history";
import { vaultDepositUri } from "../lib/quantum";
import { CHAIN, type Hex } from "../lib/wallet";
import { Icon } from "../native/icons";
import { QrCode } from "../native/QrCode";
import { Sheet } from "../native/Sheet";
import { GroupedAddress, Segmented } from "../native/ui";

type Target = "wallet" | "vault";

export function ReceiveSheet({ open, onClose, account }: { open: boolean; onClose: () => void; account: Hex }): ReactNode {
  const [target, setTarget] = useState<Target>("wallet");
  const vaultUri = vaultDepositUri(account);
  const useVault = target === "vault" && vaultUri !== null;
  const uri = useVault ? vaultUri : `ethereum:${account}@${CHAIN.id}`;

  const log = (): void => {
    record<ReceiveItem>({ kind: "receive", account, status: "success", target: useVault ? "vault" : "wallet", uri });
  };
  const copy = async (): Promise<void> => {
    if (await copyText(useVault ? uri : account, useVault ? "Deposit link copied" : "Address copied")) log();
  };
  const share = async (): Promise<void> => {
    const res = await shareText({ title: "Qi Wallet address", text: useVault ? uri : account });
    if (res !== "none") log();
  };

  return (
    <Sheet open={open} onClose={onClose} title="Quantum Receive">
      <div className="receive">
        {vaultUri !== null && (
          <Segmented
            label="Receive into"
            value={target}
            onChange={setTarget}
            options={[{ value: "wallet", label: "Wallet" }, { value: "vault", label: "Quantum Vault" }]}
          />
        )}
        <div className="qr-wrap">
          <QrCode value={uri} label={useVault ? "Quantum Vault deposit QR code" : "Wallet address QR code"} />
        </div>
        <div className="addr-box">
          <span className="rc-k">{useVault ? "Deposits into the Quantum Vault of" : "Your address"}</span>
          <GroupedAddress address={account} />
        </div>
        <div className="row-actions">
          <button className="btn lg" onClick={() => void copy()}>{Icon.copy}Copy</button>
          <button className="btn ghost lg" onClick={() => void share()}>{Icon.share}Share</button>
        </div>
      </div>
    </Sheet>
  );
}
