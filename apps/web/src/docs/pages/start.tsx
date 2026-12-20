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
            <DocLink to="quantum-transfer">Quantum Transfer</DocLink> adds a hash-based signature to
            ETH transfers, from one reusable Quantum Key. They are sent from a Quantum Vault on chain 4663, which checks both
            signatures.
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
            ["Two kinds of math", "A Quantum Transfer needs your wallet's signature and a hash-based one from your Quantum Key. One without the other is refused."],
            ["One key, many signatures", "The Quantum Key signs again and again. Signatures are 59% smaller than the one-time ones it replaces, and a spend costs less than half the gas."],
            ["24 words, everything back", "One recovery phrase restores your wallet and your Quantum Key, through a derivation that uses hashes only."],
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
            ["quantum-key", "Quantum Key", "The scheme, the numbers and how the app treats the key."],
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
            ["Get a wallet", <p>Tap Connect wallet. Create a new wallet in the app (24 words, sealed on your device with your password), import one you already have with its recovery phrase, private key or Qi backup file, or connect the wallet you already use from its app browser or a browser extension. Keys stay on your device; Qi Wallet's servers never see them.</p>],
            ["Write down your phrase", <p>A new wallet shows its 24 words once and asks for three of them back. The same words bring back your Quantum Key. An encrypted backup file is one tap away in Settings.</p>],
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
            ["Get your Quantum Key", <p>A wallet with 24 words already has it. Any other wallet creates one on the Quantum Key step, from your device's random source. Nothing is sent anywhere.</p>],
            ["Open your vault", <p>On the Quantum Transfer screen, open your <DocLink to="quantum-vault">Quantum Vault</DocLink> with a first deposit. A vault holds up to 0.05 ETH. Keep some ETH in your wallet for network fees.</p>],
            ["Compose", <p>Send to any address or to a Quantum Vault, then enter the recipient and the amount. Quantum Shield holds a look-alike of a saved contact until you confirm it. The signature expires ten minutes after it is made.</p>],
            ["Sign", <p>The Quantum Key signs the exact transfer, and the app verifies the signature on your device right away.</p>],
            ["Confirm", <p>Confirm in your wallet. The vault checks both signatures before anything moves.</p>],
            ["Keep the receipt", <p>Every transfer ends with a Quantum Receipt: the key that signed, the signature number and the message that was verified.</p>],
          ]}
        />
      ),
    },
    {
      h: "Back up your keys",
      body: (
        <KeyIdea title="One backup covers every future key">
          Every Quantum Key of a wallet comes from the same secret, so the 24 words, or one encrypted file, restore them all.
          The file is sealed with a password-derived key and authenticated encryption. Details in{" "}
          <DocLink to="key-schedule">Phrase, backup and rotation</DocLink>.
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
            ["L1", "Device", "Your wallet key, the Quantum Key and the passkey live here. Signing happens here and nowhere else."],
            ["L2", "Quantum Shield", "Decodes any request into plain language and applies the rule set, so you see a verdict and its reason."],
            ["L3", "Services", "Quantum Check, Quantum Radar and the live index read the chain through one API. They advise and never hold keys."],
            ["L4", "Contracts", "The Quantum Vault verifies Quantum Key signatures and enforces the nonce, the cap and the exit timelock. Deployed on chain 4663."],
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
            { t: "Device", s: "Quantum Key signature" },
            { t: "Vault", s: "verify both", accent: true },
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
