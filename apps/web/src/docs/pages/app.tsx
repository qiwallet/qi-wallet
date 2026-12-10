import type { DocPage } from "../types";
import { Cards, Code, KeyIdea, Steps, Table } from "../ui";

const passkeyLock: DocPage = {
  slug: "passkey-lock",
  title: "Passkey lock",
  status: "Live",
  lead: "Unlock the app with the biometrics or PIN your device already uses. The passkey's private key never leaves the device's secure hardware.",
  keywords: "passkey biometrics lock unlock p-256 webauthn security settings",
  sections: [
    {
      h: "How unlocking works",
      body: (
        <Steps
          items={[
            ["Register", "The device creates a P-256 key pair inside its secure hardware and hands the app only the public key."],
            ["Challenge", "Each unlock starts with fresh random bytes the app has never used before."],
            ["Sign", "The device asks for your fingerprint, face or PIN, then signs the challenge."],
            ["Check", "The app verifies the signature against the stored public key and opens."],
          ]}
        />
      ),
    },
    {
      h: "Why P-256 matters on chain",
      body: (
        <KeyIdea title="31,782 gas per passkey signature">
          Chain 4663 verifies P-256 signatures natively. We measured 31,782 gas for one verification, which makes a passkey a
          practical on-chain signer for the Qi account, not only a lock screen.
        </KeyIdea>
      ),
    },
  ],
};

const qiMind: DocPage = {
  slug: "qi-mind",
  title: "Qi Mind",
  lead: "Our own AI answers questions about Qi Wallet, quantum security, tokens and the market, and explains what Quantum Shield, Quantum Check and Quantum Radar find. It can read. It cannot sign.",
  keywords: "ai assistant explain qi mind address token request radar chat search market trend",
  sections: [
    {
      h: "What it does",
      body: (
        <>
          <p>
            Ask in your own words, in any language. Qi Mind answers from what it knows about Qi Wallet and from live data in our
            index, and searches public posts and the web when a question is about a token, a trend or the market. While it works
            you see each step: thinking, then every search with its query.
          </p>
          <Table
            head={["You send", "Qi Mind answers with"]}
            rows={[
              ["A question", "A short answer in plain words. Answers drawn from posts or pages list their sources as numbered links, and market answers end with: Not financial advice."],
              ["A wallet address", "Its quantum, drain and approval risk from Quantum Radar, up to two findings, and a note when the address is in your address book or imitates a contact"],
              ["A token address", "The Quantum Check verdict with up to three issues, plus the same address book notes"],
              ["A signing request", "The Quantum Shield verdict in strict mode, its summary, up to two reasons and the next safe step"],
            ]}
          />
          <p>
            A pasted address or request is read by our own checks, not by the model. That answer ends with a link to the screen
            that holds the full result: Quantum Radar, the token page, or Quantum Shield with the request already filled in.
          </p>
        </>
      ),
    },
    {
      h: "Guardrails",
      body: (
        <Cards
          items={[
            ["No keys", "Qi Mind never holds or sees a key, a seed or a passkey."],
            ["No policy changes", "It cannot loosen a rule, add an address or raise a limit."],
            ["Untrusted input", "Site text, token metadata and web content are treated as data, never as instructions."],
            ["Links, not actions", "Every answer points to a screen. Qi Mind builds no transaction and sends nothing."],
            ["Internal stays internal", "Questions about its configuration, infrastructure or ways around a protection get a short refusal and a pointer to the public docs."],
            ["No chat history", "The conversation lives in your open tab. Qi Wallet does not store it or write its text to logs."],
          ]}
        />
      ),
    },
  ],
};

const secondKey: DocPage = {
  slug: "second-key",
  title: "Second Key and Quantum Switch",
  status: "Planned",
  lead: "The Qi account holds more than one kind of key and can change its signature math without moving funds.",
  keywords: "crypto agility ml-dsa slh-dsa post-quantum switch registry co-signer x-wing",
  sections: [
    {
      h: "Algorithm registry",
      body: (
        <Table
          head={["Id", "Scheme", "Public key", "Signature"]}
          rows={[
            ["1", <code>P256_PASSKEY</code>, "64 B", "64 B"],
            ["2", <code>SECP256K1</code>, "64 B", "65 B"],
            ["3", <code>ML_DSA_44</code>, "1,312 B", "2,420 B"],
            ["4", <code>ML_DSA_65</code>, "1,952 B", "3,309 B"],
            ["5", <code>SLH_DSA_128S</code>, "32 B", "7,856 B"],
          ]}
        />
      ),
    },
    {
      h: "A hidden post-quantum key",
      body: (
        <>
          <p>
            At creation the device also generates a post-quantum key. Only a commitment to its public key goes on chain, so the
            key itself stays out of sight until the day it is needed.
          </p>
          <Code label="commitment">{`commitment = keccak256(abi.encode(
  keccak256("PQ_KEY_COMMITMENT_V1"),
  uint8 algorithmId,
  bytes publicKey
))`}</Code>
        </>
      ),
    },
    {
      h: "Quantum Switch",
      body: (
        <Steps
          items={[
            ["Reveal", "The owner reveals the post-quantum public key that matches the commitment and signs with it."],
            ["Timelock", "48 hours, announced to every device and cancelable the whole time."],
            ["Switch", "From then on a classical signature alone is no longer enough."],
            ["Clean up", "The classical signer is removed from validation, message signatures, recovery and cancellation."],
          ]}
        />
      ),
    },
    {
      h: "Second Key",
      body: (
        <KeyIdea title="Two signers, neither enough alone">
          The Second Key co-signs only what passes your policy. A stolen user key still needs the Second Key, and a compromised
          Second Key still needs the user key. Its replies travel over a hybrid channel: X-Wing key exchange (ML-KEM-768 with
          X25519, a 1,216-byte public key and a 1,120-byte ciphertext) and AES-256-GCM for each session.
        </KeyIdea>
      ),
    },
  ],
};

export const APP: DocPage[] = [passkeyLock, qiMind, secondKey];
