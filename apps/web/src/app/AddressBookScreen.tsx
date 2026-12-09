import { useMemo, useState, type ReactNode } from "react";
import { findLookAlike } from "@qi/core";
import { isAddress } from "../lib/api";
import { copyText, toast } from "../lib/feedback";
import { when } from "../lib/format";
import { canScan } from "../lib/scan";
import { addressBook, type Contact } from "../lib/state";
import { useStore } from "../lib/store";
import type { Hex } from "../lib/wallet";
import { Identicon } from "../native/Identicon";
import { Icon } from "../native/icons";
import { Scanner } from "../native/Scanner";
import { Screen } from "../native/Screen";
import { Sheet } from "../native/Sheet";
import { Empty, Field, Glyph, GroupedAddress } from "../native/ui";

type Props = { back: () => void; backLabel: string };

function Editor({ contact, onDone }: { contact: Contact | null; onDone: () => void }): ReactNode {
  const book = useStore(addressBook);
  const [address, setAddress] = useState(contact?.address ?? "");
  const [label, setLabel] = useState(contact?.label ?? "");
  const [scan, setScan] = useState(false);
  const clean = address.trim().toLowerCase();
  const valid = isAddress(clean);
  const others = useMemo(() => book.filter((c) => c.address !== contact?.address), [book, contact]);
  const duplicate = valid && others.some((c) => c.address === clean);
  const twin = valid && !duplicate ? findLookAlike(clean, others.map((c) => c.address)) : null;
  const twinLabel = twin ? others.find((c) => c.address === twin.target.toLowerCase())?.label ?? "" : "";

  const save = (): void => {
    if (!valid || duplicate || !label.trim()) return;
    const entry: Contact = { address: clean as Hex, label: label.trim().slice(0, 32), addedAt: contact?.addedAt ?? Date.now() };
    addressBook.set((list) => (contact ? list.map((c) => (c.address === contact.address ? entry : c)) : [entry, ...list]));
    toast(contact ? "Contact updated" : "Contact added", "ok");
    onDone();
  };

  return (
    <div className="stack">
      <Field label="Address">
        <div className="addr-input">
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="0x" spellCheck={false} autoCapitalize="off" autoComplete="off" className="mono" />
          {canScan() && <button type="button" className="icon-btn sm" onClick={() => setScan(true)} aria-label="Scan QR">{Icon.scan}</button>}
        </div>
      </Field>
      {valid && <GroupedAddress address={clean} compare={twin?.target ?? null} />}
      <Field label="Label">
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name" maxLength={32} />
      </Field>
      {address.trim() && !valid && <p className="msg bad">Not a valid address</p>}
      {duplicate && <p className="msg bad">Already in your address book</p>}
      {twin && (
        <div className="recipient warn">
          <Glyph tone="attention" size={22} />
          <span>Looks like {twinLabel || "a saved contact"}, but differs in the middle</span>
        </div>
      )}
      <button className={`btn lg ${twin ? "ghost" : ""}`} onClick={save} disabled={!valid || duplicate || !label.trim()}>
        {Icon.check}{twin ? "Add anyway" : contact ? "Save" : "Add contact"}
      </button>
      <Scanner
        open={scan}
        onClose={() => setScan(false)}
        onResult={(target) => {
          setAddress(target.address);
          setScan(false);
        }}
      />
    </div>
  );
}

export function AddressBookScreen({ back, backLabel }: Props): ReactNode {
  const book = useStore(addressBook);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Contact | null>(null);
  const [editing, setEditing] = useState(false);

  const close = (): void => {
    setOpen(null);
    setEditing(false);
  };

  const remove = (c: Contact): void => {
    addressBook.set((list) => list.filter((x) => x.address !== c.address));
    toast("Contact removed", "info");
    close();
  };

  return (
    <Screen
      title="Address book"
      back={back}
      backLabel={backLabel}
      accessory={<button className="icon-btn sm" onClick={() => setAdding(true)} aria-label="Add contact">{Icon.plus}</button>}
    >
      {book.length === 0 ? (
        <Empty icon={Icon.book} title="No contacts yet" action={<button className="btn" onClick={() => setAdding(true)}>{Icon.plus}Add contact</button>} />
      ) : (
        <div className="list">
          {book.map((c) => (
            <button key={c.address} className="row" onClick={() => setOpen(c)}>
              <span className="row-icon"><Identicon address={c.address} size={32} /></span>
              <span className="row-text">
                <span className="row-label">{c.label}</span>
                <span className="row-sub mono">{c.address.slice(0, 6)}…{c.address.slice(-4)}</span>
              </span>
              <span className="row-chev">{Icon.chevron}</span>
            </button>
          ))}
        </div>
      )}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add contact">
        {adding && <Editor contact={null} onDone={() => setAdding(false)} />}
      </Sheet>

      <Sheet open={open !== null} onClose={close} title={open?.label ?? "Contact"}>
        {open && (editing ? (
          <Editor contact={open} onDone={close} />
        ) : (
          <div className="stack">
            <div className="addr-box">
              <Identicon address={open.address} size={40} />
              <GroupedAddress address={open.address} />
            </div>
            <p className="muted">Added {when(open.addedAt)}</p>
            <div className="sheet-actions">
              <button className="sa" onClick={() => void copyText(open.address)}><span>{Icon.copy}</span>Copy</button>
              <button className="sa" onClick={() => setEditing(true)}><span>{Icon.doc}</span>Edit</button>
              <button className="sa danger-text" onClick={() => remove(open)}><span>{Icon.trash}</span>Remove</button>
            </div>
          </div>
        ))}
      </Sheet>
    </Screen>
  );
}
