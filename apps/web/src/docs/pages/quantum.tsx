import type { DocPage } from "../types";
import { Cards, Code, DocLink, Flow, KeyIdea, LamportFigure, Steps, Table } from "../ui";

const quantumTransfer: DocPage = {
  slug: "quantum-transfer",
  title: "Quantum Transfer",
  status: "Testnet",
  lead: "Send ETH with a signature a quantum computer cannot forge. Every transfer uses a fresh one-time key and retires it in the same step.",
  keywords: "send transfer quantum resistant post-quantum vault",
  sections: [
    {
      h: "Why a new kind of transfer",
      body: (
        <>
          <p>
            An ordinary wallet signs with ECDSA over the secp256k1 curve. The first time an address sends a transaction, its
            public key becomes public. Shor's algorithm, run on a large enough quantum computer, turns that public key back into
            the private key. Every address that has ever sent is waiting on that day.
          </p>
          <p>
            Hash functions carry none of that structure. The best known quantum attack on a keccak256 preimage is Grover's
            search, which still needs about 2<sup>128</sup> operations. Quantum Transfer moves the part of the signature that
            matters onto hashes alone.
          </p>
        </>
      ),
    },
    {
      h: "How it flows",
      body: (
        <Steps
          items={[
            ["Arm", "A 32-byte seed on your device derives key #0. Its 32-byte commitment opens your vault."],
            ["Compose", "Action, recipient, amount, expiry and the commitment of the next key form the message."],
            ["Sign", "For each of the 256 digest bits, one secret is revealed and the other half is sent as its hash."],
            ["Verify", "The vault rebuilds the full public key from the signature and compares its hash with the commitment."],
            ["Rotate", "The next commitment is installed, the nonce moves forward and the used key is retired for good."],
          ]}
        />
      ),
    },
    {
      h: "Two keys, two kinds of math",
      body: (
        <KeyIdea title="A vault stays safe while either key holds">
          Every vault call must come from your wallet address and carry a valid one-time signature. A quantum attacker who
          derives the wallet's ECDSA key still lacks the one-time secret. A thief who copies the one-time seed still lacks the
          wallet. Each layer covers the failure of the other.
        </KeyIdea>
      ),
    },
    {
      h: "What a transfer can do",
      body: (
        <>
          <Table
            head={["Action", "Id", "Effect"]}
            rows={[
              [<code>TRANSFER_TO_VAULT</code>, "1", "Moves ETH into another owner's vault, so it stays behind quantum keys end to end."],
              [<code>WITHDRAW</code>, "2", "Sends ETH from the vault to any address."],
              [<code>CANCEL_EXIT</code>, "3", "Stops a pending classical exit. Recipient and amount must be zero."],
              [<code>ROTATE</code>, "4", "Retires the current key and arms the next one without moving ETH. Recipient and amount must be zero."],
            ]}
          />
          <p>
            Once a one-time signature verifies, its key is retired whatever happens next. An action that cannot run when it lands,
            for example an expired request or a short balance, is skipped with <code>SpendSkipped</code> and a reason, and the ETH
            stays in the vault. A published signature never leaves its key current.
          </p>
        </>
      ),
    },
  ],
};

const oneTimeSignatures: DocPage = {
  slug: "one-time-signatures",
  title: "Hash-based one-time signatures",
  lead: "The signature scheme behind every Quantum Transfer, with our exact parameters and the change that makes it cheap to verify on chain.",
  keywords: "lamport keccak hash signature ots grover preimage",
  sections: [
    {
      h: "The scheme in one picture",
      body: (
        <>
          <p>
            A one-time key is 256 pairs of 32-byte secrets. To sign a 256-bit digest, you go bit by bit: reveal the first secret
            of the pair when the bit is 0 and the second when it is 1. Anyone can hash what you revealed and match it against
            your public key. Forging a signature means finding a secret from its hash, which is a preimage attack on keccak256.
          </p>
          <LamportFigure />
        </>
      ),
    },
    {
      h: "Parameters",
      body: (
        <Table
          head={["Item", "Value"]}
          rows={[
            ["Hash", "keccak256"],
            ["Digest", "256 bits, read most significant bit first"],
            ["Secret key", "256 × 2 × 32 bytes = 16,384 bytes"],
            ["Public key", "512 hashes = 16,384 bytes"],
            ["Stored on chain", "32 bytes (one commitment)"],
            ["Signature", "256 revealed secrets + 256 hashes = 16,384 bytes"],
            ["Gas per transfer", "about 678,000, the EIP-7623 calldata floor, measured on testnet 46630"],
            ["Quantum security", "about 2^128 work (Grover on a 256-bit preimage)"],
          ]}
        />
      ),
    },
    {
      h: "The half-open signature",
      body: (
        <>
          <p>
            A textbook verifier keeps the full 16 KB public key in storage. We keep a single hash of it instead, and let the
            signature carry the rest. For every bit the signature holds the revealed secret and the public hash of the secret
            that stays hidden. The verifier hashes each revealed secret into its slot, drops the provided hash into the other
            slot and hashes all 512 slots together. One equality with the stored commitment proves all 256 revealed secrets at
            once.
          </p>
          <Code label="verifier, solidity">{`for (uint256 i; i < 256; ++i) {
    uint256 shownAt = 2 * i + ((bits >> (255 - i)) & 1);
    publicKey[shownAt]     = keccak256(abi.encode(revealed[i]));
    publicKey[shownAt ^ 1] = others[i];
}
return keccak256(abi.encodePacked(publicKey)) == commitment;`}</Code>
          <p>
            Storage per vault key drops from 16,384 bytes to 32. Calldata is not free, though. Testnet 46630 applies the
            EIP-7623 calldata floor of 10 gas per calldata token, and a quantum transfer carries about 16 KB of calldata, so the
            floor, not the verifier's compute, sets the price. We measured about 678,000 gas per transfer on testnet 46630.
          </p>
          <Code label="calldata floor, measured on testnet 46630">{`tokens = zero bytes + 4 × non-zero bytes
       = 168 + 4 × 16,380 = 65,688
floor  = 21,000 + 10 × 65,688 = 677,880 gas`}</Code>
        </>
      ),
    },
    {
      h: "One key, one signature",
      body: (
        <>
          <p>
            A second signature with the same key reveals the other secret for every bit where the two digests differ. With both,
            an attacker can sign some third digests. Qi Wallet makes reuse impossible at three levels.
          </p>
          <Cards
            items={[
              ["On the device", "The signing object is bound to one digest. Asked to sign a different one, it refuses."],
              ["On the chain", "A commitment can be installed only once per owner. A key that was ever used is refused forever."],
              ["After a failure", "A verified signature always retires its key, even when the action is skipped. A send that never reached the chain is resent with the same signature."],
            ]}
          />
        </>
      ),
    },
  ],
};

const keySchedule: DocPage = {
  slug: "key-schedule",
  title: "Key schedule and rotation",
  lead: "One 32-byte seed derives every key a vault will ever use. Each key signs exactly once and introduces the next.",
  keywords: "seed derivation rotation backup scrypt aes gcm quantum keys",
  sections: [
    {
      h: "Deriving the secrets",
      body: (
        <>
          <Code label="derivation">{`seed          = 32 random bytes from the device
sk[n][i][b]   = keccak256(seed ‖ uint32 n ‖ uint16 i ‖ uint8 b)
pk[n][i][b]   = keccak256(sk[n][i][b])
commitment[n] = keccak256(pk[n][0][0] ‖ pk[n][0][1] ‖ … ‖ pk[n][255][1])`}</Code>
          <p>
            <code>n</code> is the key index, <code>i</code> the bit position from 0 to 255 and <code>b</code> the side of the
            pair. Keys are computed on demand, so the device never stores more than the seed.
          </p>
        </>
      ),
    },
    {
      h: "The chain of keys",
      body: (
        <Flow
          nodes={[
            { t: "Key #0", s: "opens the vault" },
            { t: "Key #1", s: "committed by #0" },
            { t: "Key #2", s: "committed by #1" },
            { t: "Key #n+1", s: "always armed", accent: true },
          ]}
        />
      ),
    },
    {
      h: "Rotation inside the message",
      body: (
        <>
          <p>
            The commitment of the next key is one of the signed fields. Nobody can swap in a key of their own without breaking
            the signature, the vault is never left without a valid next key, and rotation needs no transaction of its own.
          </p>
          <KeyIdea title="Retired means retired">
            Each installed commitment is recorded per owner. Even after a vault closes and opens again, the nonce keeps counting
            and every earlier key stays unusable.
          </KeyIdea>
        </>
      ),
    },
    {
      h: "Encrypted backup",
      body: (
        <Table
          head={["Step", "Choice"]}
          rows={[
            ["Key derivation", "scrypt with N = 2^17, r = 8, p = 1, or PBKDF2-SHA256 where memory is short"],
            ["Cipher", "AES-256-GCM"],
            ["Associated data", "The file header, so any change to version or parameters fails decryption"],
            ["Custody", "The file stays with you. Qi Wallet never receives it."],
          ]}
        />
      ),
    },
  ],
};

const messageBinding: DocPage = {
  slug: "message-binding",
  title: "Message binding",
  lead: "A one-time signature is only as strong as what it signs. Ours binds ten fields, so a signature cannot be moved, replayed or stretched.",
  keywords: "digest replay domain separation nonce expiry chainid abi encode",
  sections: [
    {
      h: "The digest",
      body: (
        <Code label="digest">{`digest = keccak256(
  abi.encode(MESSAGE_TAG, chainid, vault, owner, nonce) ‖
  abi.encode(action, to, amount, nextCommitment, expiry)
)

MESSAGE_TAG = keccak256("QI_QUANTUM_VAULT_V1")`}</Code>
      ),
    },
    {
      h: "What each field stops",
      body: (
        <Table
          head={["Field", "Stops"]}
          rows={[
            [<code>MESSAGE_TAG</code>, "Reuse of the signature in any other protocol or a future vault version"],
            [<code>chainid</code>, "Replay on another chain"],
            [<code>vault</code>, "Replay against another deployment"],
            [<code>owner</code>, "Use of the signature by anyone else"],
            [<code>nonce</code>, "Replay of an earlier signature"],
            [<code>action</code>, "Turning a cancel into a withdrawal"],
            [<code>to</code>, "Redirecting the funds"],
            [<code>amount</code>, "Changing the value"],
            [<code>nextCommitment</code>, "Swapping in an attacker's next key"],
            [<code>expiry</code>, "Holding a signature back to use later"],
          ]}
        />
      ),
    },
    {
      h: "Same digest everywhere",
      body: (
        <p>
          The app computes the digest locally and the vault exposes the same computation as a view function,{" "}
          <code>messageHash(owner, nonce, action, to, amount, nextCommitment, expiry)</code>. Anyone can check a digest before
          it is signed, and anyone can recompute it from a receipt afterwards.
        </p>
      ),
    },
  ],
};

const quantumVault: DocPage = {
  slug: "quantum-vault",
  title: "Quantum Vault",
  status: "Testnet",
  lead: "The contract that holds ETH behind quantum keys. No admin, no upgrade path, no fees: it answers to your keys and nothing else.",
  keywords: "contract solidity interface events errors limits",
  sections: [
    {
      h: "Lifecycle",
      body: (
        <Steps
          items={[
            ["Open", <p><code>open(commitment)</code> installs key #0, with an optional deposit in the same call.</p>],
            ["Fund", <p><code>deposit()</code> or <code>depositTo(owner)</code>. Anyone may fund an open vault, except while a classical exit is waiting or executable.</p>],
            ["Spend", <p><code>quantumSend(...)</code> from your wallet, or <code>quantumSendFor(...)</code> with your wallet's EIP-712 signature through any relayer, verifies the current key, installs the next one and runs the action or skips it with a reason.</p>],
            ["Exit", <p><code>requestClassicalExit</code> and <code>executeClassicalExit</code>, the guarded way out.</p>],
          ]}
        />
      ),
    },
    {
      h: "Interface",
      body: (
        <Code label="QuantumVault, solidity">{`function open(bytes32 commitment) external payable;
function deposit() external payable;
function depositTo(address owner) external payable;

function quantumSend(
    uint8 action,
    address to,
    uint256 amount,
    bytes32 nextCommitment,
    uint64 expiry,
    bytes32[256] calldata revealed,
    bytes32[256] calldata others
) external;

function quantumSendFor(
    address owner,
    uint8 action,
    address to,
    uint256 amount,
    bytes32 nextCommitment,
    uint64 expiry,
    bytes calldata ownerSignature,
    bytes32[256] calldata revealed,
    bytes32[256] calldata others
) external;

function requestClassicalExit(address to) external;
function executeClassicalExit() external;

function messageHash(
    address owner, uint256 nonce, uint8 action, address to,
    uint256 amount, bytes32 nextCommitment, uint64 expiry
) external view returns (bytes32);
function sendTypedDataHash(
    address owner, uint256 nonce, uint8 action, address to,
    uint256 amount, bytes32 nextCommitment, uint64 expiry
) external view returns (bytes32);
function previewSend(
    address owner, uint8 action, address to,
    uint256 amount, bytes32 nextCommitment, uint64 expiry
) external view returns (uint8 reason);
function vaultOf(address owner) external view returns (VaultInfo memory);
function exitState(address owner) external view returns (uint8);
function isCommitmentUsed(address owner, bytes32 commitment) external view returns (bool);`}</Code>
      ),
    },
    {
      h: "Events",
      body: (
        <Table
          head={["Event", "Emitted when"]}
          rows={[
            [<code>VaultOpened(owner, commitment, nonce)</code>, "A vault opens with its first key"],
            [<code>Deposited(owner, from, amount)</code>, "ETH arrives, from the owner or anyone else"],
            [<code>KeyRotated(owner, nonce, commitment)</code>, "A quantum signature retires a key and arms the next"],
            [<code>TransferredToVault(from, to, amount)</code>, "ETH moves vault to vault"],
            [<code>Withdrawn(owner, to, amount)</code>, "ETH leaves the vault"],
            [<code>SpendSkipped(owner, nonce, reason)</code>, "A verified request could not run: its key is retired and the ETH stays"],
            [<code>ClassicalExitRequested(owner, to, executableAt)</code>, "The wallet key alone asks for an exit"],
            [<code>ClassicalExitCancelled(owner)</code>, "A quantum signature stops that exit"],
            [<code>ClassicalExitExecuted(owner, to, amount)</code>, "The exit completes and the vault closes"],
          ]}
        />
      ),
    },
    {
      h: "Parameters",
      body: (
        <Table
          head={["Constant", "Value"]}
          rows={[
            [<code>EXIT_DELAY</code>, "7 days by default, fixed at deployment between 1 and 90 days"],
            [<code>EXIT_WINDOW</code>, "7 days to execute a matured exit"],
            [<code>MAX_VAULT_BALANCE</code>, "0.05 ETH per vault"],
            [<code>MESSAGE_TAG</code>, <code>keccak256("QI_QUANTUM_VAULT_V1")</code>],
            ["EIP-712 domain", <span><code>Qi Quantum Vault</code>, version <code>2</code>, for relayed requests</span>],
            ["Skip reasons", "1 expired, 2 insufficient balance, 3 no receiver, 4 receiver exiting, 5 receiver cap, 6 no exit, 7 payout failed"],
            ["Exit states", "0 none, 1 waiting, 2 executable, 3 expired"],
          ]}
        />
      ),
    },
    {
      h: "Errors",
      body: (
        <Table
          head={["Error", "Meaning"]}
          rows={[
            [<code>InvalidSignature()</code>, "The rebuilt public key does not hash to the commitment"],
            [<code>CommitmentReused()</code>, "This key was installed for the owner before"],
            [<code>InvalidOwnerSignature()</code>, "A relayed request lacks a valid wallet signature"],
            [<code>CapExceeded(balance, cap)</code>, "The deposit would lift the vault above its cap"],
            [<code>ExitPending()</code>, "A deposit while a classical exit is waiting or executable"],
            [<code>InvalidRecipient()</code>, "A transfer or withdrawal to the zero address"],
            [<code>InvalidAmount()</code>, "A zero amount, or a recipient or amount on an action that takes none"],
            [<code>UnknownAction(action)</code>, "An action id other than 1 to 4"],
            [<code>InsufficientGas()</code>, "The payout was starved of gas; the same request can be sent again"],
            [<code>ExitNotReady(executableAt)</code>, "The exit delay has not passed yet"],
            [<code>ExitExpired(expiredAt)</code>, "The execution window has closed"],
            [<code>NoVault(owner)</code>, "The owner has no open vault"],
          ]}
        />
      ),
    },
  ],
};

const classicalExit: DocPage = {
  slug: "classical-exit",
  title: "Classical exit",
  lead: "A way out that never depends on the one-time seed, guarded so that only a quantum signature can stop it.",
  keywords: "recovery timelock exit cancel lost seed",
  sections: [
    {
      h: "Why it exists",
      body: (
        <p>
          A seed can be lost. The classical exit lets the wallet key alone recover the vault: request an exit to an address,
          wait out the delay, then move the whole balance there inside the execution window. The vault closes when it completes.
        </p>
      ),
    },
    {
      h: "Timeline",
      body: (
        <Flow
          nodes={[
            { t: "Request", s: "wallet key only" },
            { t: "Delay", s: "7 days" },
            { t: "Window", s: "7 days to execute" },
            { t: "Executed", s: "vault closes", accent: true },
          ]}
        />
      ),
    },
    {
      h: "The guard",
      body: (
        <KeyIdea title="Only a quantum signature can cancel">
          Because a request needs only the wallet key, the exit is watched. Every device alerts on{" "}
          <code>ClassicalExitRequested</code>, and a <code>CANCEL_EXIT</code> signed with the one-time key stops it. An attacker
          holding only the wallet key cannot cancel your cancel and cannot spend before the delay ends. A new request replaces
          the pending one and restarts the clock. While an exit is waiting or executable, deposits are refused, so nothing new
          leaves with it. <code>exitState</code> tells a waiting exit from an executable or expired one.
        </KeyIdea>
      ),
    },
    {
      h: "Opening again",
      body: (
        <p>
          After an exit, <code>open()</code> works again for the same owner. The exit moves the nonce past the key that was
          current, so the new vault starts at the key index equal to the nonce, and every earlier commitment stays refused. No
          retired key ever comes back.
        </p>
      ),
    },
  ],
};

const quantumReceipt: DocPage = {
  slug: "quantum-receipt",
  title: "Quantum Receipt",
  lead: "Every Quantum Transfer leaves a receipt that anyone can verify from public chain data, without trusting Qi Wallet.",
  keywords: "receipt proof verify independent audit",
  sections: [
    {
      h: "What a receipt shows",
      body: (
        <Table
          head={["Field", "Meaning"]}
          rows={[
            ["Transaction", "The hash of the transaction that carried the signature"],
            ["Action", "Transfer to vault, withdraw or cancel exit, with recipient and amount"],
            ["Key retired", "The index of the one-time key that signed, now unusable"],
            ["Key armed", "The commitment of the next key, installed in the same step"],
            ["Digest", "The 32-byte message the key signed"],
            ["Signature", "16,384 bytes, verified on device before sending and by the vault on chain"],
          ]}
        />
      ),
    },
    {
      h: "Verify it yourself",
      body: (
        <Steps
          items={[
            ["Read the call", <p>The <code>quantumSend</code> input holds every signed field and the full signature.</p>],
            ["Recompute the digest", <p>Call <code>messageHash</code> on the vault with those fields, or compute it locally with the layout in <DocLink to="message-binding">Message binding</DocLink>.</p>],
            ["Rebuild the public key", "Hash each revealed secret into its slot and place each provided hash in the other slot."],
            ["Compare", <p>The hash of the 512 slots must equal the commitment active at that nonce, taken from the previous <code>KeyRotated</code> or <code>VaultOpened</code> event.</p>],
            ["Check the rotation", <p>The transaction's <code>KeyRotated</code> event shows the next nonce and the newly armed commitment.</p>],
          ]}
        />
      ),
    },
  ],
};

const securityModel: DocPage = {
  slug: "security-model",
  title: "Security model",
  lead: "What the design relies on, what each layer answers, and where the quantum layer applies.",
  keywords: "threat model assumptions attacks defense",
  sections: [
    {
      h: "Assumptions",
      body: (
        <ul>
          <li>keccak256 resists preimage search: about 2<sup>256</sup> work classically and 2<sup>128</sup> with Grover.</li>
          <li>The device's random source produces an unpredictable seed.</li>
          <li>The device is not under an attacker's control at the moment it signs.</li>
        </ul>
      ),
    },
    {
      h: "Threats and answers",
      body: (
        <Table
          head={["Threat", "Answer"]}
          rows={[
            ["A quantum computer derives the wallet key", "Vault spends still need the one-time signature"],
            ["The seed is copied", "Vault spends still need the wallet"],
            ["Signature replay", "Ten bound fields, including chain id, vault, nonce and expiry"],
            ["One-time key reuse", "Refused on the device and on chain"],
            ["A failed send makes a signature public", "The same signature is resent; no second digest is ever signed"],
            ["The wallet key requests an exit", "A 7-day delay, alerts on every device and a quantum-signed cancel"],
            ["Contract takeover", "There is no admin role and no upgrade path"],
            ["A drainer request", <>Quantum Shield reads it in plain words and marks it Blocked with the reason. See <DocLink to="quantum-shield">Quantum Shield</DocLink>.</>],
            ["A rug token", <>Quantum Check rejects it, and Quantum Shield stops the buy while it is on. See <DocLink to="quantum-check">Quantum Check</DocLink>.</>],
          ]}
        />
      ),
    },
    {
      h: "Scope",
      body: (
        <p>
          The quantum layer protects what sits in a Quantum Vault. Assets held at an ordinary address keep that address's
          signature math until they move into a vault. The full list of limits lives in the{" "}
          <DocLink to="/legal/risk">Risk disclosure</DocLink>.
        </p>
      ),
    },
  ],
};

export const QUANTUM: DocPage[] = [
  quantumTransfer,
  oneTimeSignatures,
  keySchedule,
  messageBinding,
  quantumVault,
  classicalExit,
  quantumReceipt,
  securityModel,
];
