import type { DocPage } from "../types";
import { Cards, DocLink, Flow, KeyIdea, Layers, Steps, Tiles } from "../ui";

const introduction: DocPage = {
  slug: "introduction",
  title: "Introduction",
  lead: "Qi Wallet is built around one idea: the math that guards your funds should be able to change before it breaks. These docs show how every piece works, down to the bytes.",
  keywords: "overview about what is qi wallet",
  sections: [
    {
      h: "What Qi Wallet is",
      body: (
        <>
          <p>
            Qi Wallet is a wallet for chain 4663 that does three jobs before anything leaves your device.{" "}
            <DocLink to="quantum-shield">Quantum Shield</DocLink> reads any request in plain words and, while it is on,
            stops buys of tokens that fail Quantum Check.{" "}
            <DocLink to="quantum-check">Quantum Check</DocLink> judges a token before you swap.{" "}
            <DocLink to="quantum-transfer">Quantum Transfer</DocLink> signs ETH transfers with hash-based one-time
            signatures that a quantum computer cannot forge: a rehearsal on mainnet today, with the Quantum Vault live on
            testnet 46630.
          </p>
          <p>
            Around that core sit the tools you expect from a daily wallet: Quantum Trade for launches, Quantum Swap for moving
            between networks, Quantum Receive for payment codes, Quantum Radar for exposure checks and a passkey lock.
          </p>
        </>
      ),
    },
    {
      h: "What makes it different",
      body: (
        <Cards
          items={[
            ["Two kinds of math", "A Quantum Vault spend needs your wallet's signature and a hash-based one-time signature. Breaking one is not enough."],
            ["Rotation inside the signature", "Every quantum signature commits the next key in the same message. Rotation costs no extra transaction and can never be skipped."],
            ["32 bytes on chain", "The vault stores one hash per owner instead of a 16 KB public key. The signature carries everything else."],
            ["Refuse, not warn", "Shield and Check decide with stable rule codes. With the Shield on, a failed check stops the buy, and every block comes with its reason and a next safe step."],
            ["Fail closed", "When a mandatory check cannot run, the answer is reject. Silence never counts as safe."],
            ["Crypto agility", "The planned Qi account keeps signature schemes in a registry, so it can change its math without moving funds."],
          ]}
        />
      ),
    },
    {
      h: "Where to start",
      body: (
        <Tiles
          items={[
            ["quickstart", "Quickstart", "From install to your first Quantum Transfer."],
            ["one-time-signatures", "One-time signatures", "The scheme, our parameters and the half-open signature."],
            ["message-binding", "Message binding", "Ten fields that pin a signature to one transfer."],
            ["quantum-shield", "Quantum Shield", "Rule codes, three states and deny by default."],
            ["quantum-check", "Quantum Check", "Ten checks and the fail-closed law."],
            ["api", "API reference", "Every endpoint the app reads from."],
          ]}
        />
      ),
    },
  ],
};

const quickstart: DocPage = {
  slug: "quickstart",
  title: "Quickstart",
  lead: "From a fresh start to your first Quantum Transfer in a few minutes.",
  keywords: "install setup begin first steps passkey connect create import wallet recovery phrase",
  sections: [
    {
      h: "Set up the wallet",
      body: (
        <Steps
          items={[
            ["Open Qi Wallet", <p>Launch the app from the website. It installs to your home screen and runs full screen.</p>],
            ["Get a wallet", <p>Tap Connect wallet. Create a new wallet in the app (12 words, sealed on your device with your password), import one you already have with its recovery phrase, private key or Qi backup file, or connect the wallet you already use from its app browser or a browser extension. Keys stay on your device; Qi Wallet's servers never see them.</p>],
            ["Write down your phrase", <p>A new wallet shows its 12 words once and asks for three of them back. Then download the encrypted backup file from Settings, which also holds your Quantum key.</p>],
            ["Lock with a passkey", <p>Unlock with the biometrics or PIN your device already uses. See <DocLink to="passkey-lock">Passkey lock</DocLink>.</p>],
            ["Fund it", <p>Show your Quantum Receive code. The chain id is inside it, so the sender pays on the right network.</p>],
            ["Scan yourself", <p>Run Quantum Radar on your address to see what is exposed today.</p>],
          ]}
        />
      ),
    },
    {
      h: "Your first Quantum Transfer",
      body: (
        <Steps
          items={[
            ["Create a quantum key", <p>On the Quantum key step the app creates a 32-byte seed with your device's random source. Every one-time key is derived from it, and nothing is sent anywhere.</p>],
            ["Compose", <p>Send to any address or to a Quantum Vault, then enter the recipient and the amount. Quantum Shield holds a look-alike of a saved contact until you confirm it. The signature expires ten minutes after it is made.</p>],
            ["Sign", <p>The current one-time key signs the transfer and commits the next key in the same message. The app verifies the signature on your device right away.</p>],
            ["Rehearse", <p>On mainnet today the transfer is a rehearsal: signed and verified on your device, with nothing sent. The <DocLink to="quantum-vault">Quantum Vault</DocLink> that settles transfers on chain is live on testnet 46630.</p>],
            ["Keep the receipt", <p>Every transfer, rehearsal included, ends with a Quantum Receipt: the key used, the key armed, the message hash and the signature that was verified.</p>],
          ]}
        />
      ),
    },
    {
      h: "Back up the seed",
      body: (
        <KeyIdea title="One backup covers every future key">
          Every one-time key is derived from the same seed, so a single encrypted backup restores the whole chain of keys. The
          file is sealed with a password-derived key and authenticated encryption. Details in{" "}
          <DocLink to="key-schedule">Key schedule and rotation</DocLink>.
        </KeyIdea>
      ),
    },
  ],
};

const architecture: DocPage = {
  slug: "architecture",
  title: "Architecture",
  lead: "Five layers, each with one job. Advice happens off chain, enforcement happens on chain, and keys stay on the device.",
  keywords: "layers design system overview principles",
  sections: [
    {
      h: "The layers",
      body: (
        <Layers
          rows={[
            ["L1", "Device", "Keys, the one-time seed and the passkey live here. Signing happens here and nowhere else."],
            ["L2", "Quantum Shield", "Decodes any request into plain language and applies the rule set, so you see a verdict and its reason."],
            ["L3", "Services", "Quantum Check, Quantum Radar and the live index read the chain through one API. They advise and never hold keys."],
            ["L4", "Contracts", "The Quantum Vault verifies one-time signatures and enforces rotation, limits and the exit timelock. Live on testnet 46630."],
            ["L5", "Chain 4663", "Blocks about every 100 ms, gas in ETH and a native P-256 verifier for passkeys."],
          ]}
        />
      ),
    },
    {
      h: "Life of a transfer",
      body: (
        <Flow
          nodes={[
            { t: "You", s: "compose" },
            { t: "Shield", s: "decode + rules" },
            { t: "Device", s: "one-time signature" },
            { t: "Vault", s: "verify + rotate", accent: true },
            { t: "Receipt", s: "verifiable" },
          ]}
        />
      ),
    },
    {
      h: "Design principles",
      body: (
        <ul>
          <li><b>Deny by default.</b> A request passes because a rule allows it, not because no rule refused it.</li>
          <li><b>Fail closed.</b> An unavailable data source turns into a refusal, never a pass.</li>
          <li><b>Keys stay home.</b> Secrets are generated, stored and used on the device.</li>
          <li><b>Every refusal explains itself.</b> A stable reason code plus a next safe step.</li>
          <li><b>One gateway.</b> The app reads the chain through our API, so the browser never talks to a public node directly.</li>
          <li><b>No admin in the vault.</b> No owner role, no upgrade path, no fee switch.</li>
        </ul>
      ),
    },
  ],
};

export const HOME = introduction;
export const START: DocPage[] = [introduction, quickstart, architecture];
