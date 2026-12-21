import type { DocPage } from "../types";
import { Cards, Code, DocLink, Flow, KeyIdea, Steps, Table } from "../ui";

const quantumTransfer: DocPage = {
  slug: "quantum-transfer",
  title: "Quantum Transfer",
  status: "Live",
  lead: "Send ETH with two signatures: the one your wallet always makes, and a hash-based one from your Quantum Key.",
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
            Hash functions carry none of that structure. The best known quantum attack on them is Grover's search, which speeds
            up guessing and finds no shortcut. Quantum Transfer adds a signature made of hashes alone.
          </p>
        </>
      ),
    },
    {
      h: "How it flows",
      body: (
        <Steps
          items={[
            ["Prepare", "Your device builds the Quantum Key. Its 40-byte public key opens your vault."],
            ["Compose", "Action, recipient, amount and expiry form the message, tied to one chain, one vault and one nonce."],
            ["Sign", "The Quantum Key signs on your device. The signature is 6,772 bytes of hashes."],
            ["Check", "The app verifies the signature before anything is sent."],
            ["Verify", "The vault checks your wallet and the Quantum Key signature, moves the nonce forward and runs the action."],
          ]}
        />
      ),
    },
    {
      h: "Two keys, two kinds of math",
      body: (
        <KeyIdea title="One signature without the other is refused">
          A Quantum Transfer must come from your wallet and carry a valid Quantum Key signature. A quantum attacker who derives
          the wallet's ECDSA key still lacks the Quantum Key. A thief who copies the Quantum Key still lacks the wallet. The one
          path that needs only the wallet is the <DocLink to="classical-exit">classical exit</DocLink>, which waits 7 days in
          public and can be cancelled with the Quantum Key.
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
              [<code>TRANSFER_TO_VAULT</code>, "1", "Moves ETH into another owner's vault."],
              [<code>WITHDRAW</code>, "2", "Sends ETH from the vault to any address."],
              [<code>CANCEL_EXIT</code>, "3", "Stops a pending classical exit. Recipient and amount must be zero."],
              [<code>ROTATE</code>, "4", "Replaces the Quantum Key with a new one without moving ETH."],
            ]}
          />
          <p>
            Every verified signature uses up its nonce, whatever happens next. An action that cannot run when it lands, for
            example an expired request or a short balance, is skipped with <code>SpendSkipped</code> and a reason, and the ETH
            stays in the vault.
          </p>
        </>
      ),
    },
    {
      h: "Where it runs today",
      body: (
        <p>
          The app sends Quantum Transfers on chain 4663 from your Quantum Vault, which holds up to 0.05 ETH. The vault and its
          signature scheme are new, and neither has an external audit; start with an amount you are comfortable testing with.
          The same contract runs on testnet 46630; addresses are in <DocLink to="specifications">Specifications</DocLink>.
        </p>
      ),
    },
  ],
};

const quantumKey: DocPage = {
  slug: "quantum-key",
  title: "Quantum Key",
  lead: "One hash-based key that signs again and again. It replaces the one-time keys of earlier versions.",
  keywords: "leansphincs sphincs stateless hash signature reusable one-time lamport grover",
  sections: [
    {
      h: "The scheme",
      body: (
        <>
          <p>
            The Quantum Key uses leanSPHINCS v0.1, a stateless hash-based signature designed for post-quantum accounts and for
            cheap checks on chain. It belongs to the same family as SLH-DSA, the hash-based signature standardized in FIPS 205,
            with parameters of its own. Forging a signature means breaking the hash function; there is no curve and no lattice in
            it.
          </p>
          <p>
            Our signer follows the reference implementation and matches its published signatures byte for byte. The scheme is
            young and still being reviewed by its authors, which is why the vault never relies on it alone: your wallet signature
            stays required, and the vault has a low cap.
          </p>
        </>
      ),
    },
    {
      h: "Parameters",
      body: (
        <Table
          head={["Item", "Value"]}
          rows={[
            ["Scheme", "leanSPHINCS v0.1, standard profile"],
            ["Hash", "Keccak, 160-bit tree nodes"],
            ["Public key", "40 bytes, stored in the vault"],
            ["Signature", "6,772 bytes"],
            ["Signed message", "40 bytes"],
            ["Signing requests per key", "130,687 at most; the app asks for a new key at 100,000"],
            ["Gas per spend", "about 295,000, measured on chain 4663 and testnet 46630"],
          ]}
        />
      ),
    },
    {
      h: "From one-time keys to one key",
      body: (
        <>
          <p>
            Earlier versions signed every transfer with a fresh one-time key. That worked, and it was heavy: 16 KB per signature
            and a new commitment with each spend. One reusable key removes both.
          </p>
          <Table
            head={["", "One-time keys (v2)", "Quantum Key (v3)"]}
            rows={[
              ["Signatures per key", "1", "Up to 130,687"],
              ["Signature size", "16,384 bytes", "6,772 bytes"],
              ["Gas per spend", "677,880", "about 295,000"],
              ["After a lost send", "Resend the same signature", "Sign again"],
            ]}
          />
        </>
      ),
    },
    {
      h: "How the app treats the key",
      body: (
        <Cards
          items={[
            ["Counted first", "Every signing request is counted before it starts, so an interrupted one can only count too much."],
            ["Checked before use", "Each signature is verified on the device, twice, before it leaves the signing step."],
            ["Off the main thread", "The key is built in a background worker. The public part of its tree is kept, so the next start takes moments."],
          ]}
        />
      ),
    },
  ],
};

const keySchedule: DocPage = {
  slug: "key-schedule",
  title: "Phrase, backup and rotation",
  lead: "24 words bring back your wallet and your Quantum Key. A backup file does the same for wallets with fewer words.",
  keywords: "seed derivation rotation backup scrypt aes gcm quantum keys recovery phrase 24 words",
  sections: [
    {
      h: "Deriving the key",
      body: (
        <>
          <Code label="from a 24-word phrase">{`seed  = BIP-39 seed of the phrase (64 bytes)
root  = HMAC-SHA512("leanSPHINCS seed", seed)
path  = m / 44' / 1272979177' / account' / 0' / index'
key   = keygen(first 32 bytes at that path)`}</Code>
          <p>
            Every step is hardened and uses hashes only. The app keeps the node above the accounts, encrypted on the device. That
            node gives your Quantum Keys and reveals nothing about the phrase or your account key.
          </p>
        </>
      ),
    },
    {
      h: "Why 24 words",
      body: (
        <p>
          A 12-word phrase carries 128 bits, and a quantum search cuts that in half. 24 words carry 256 bits, so new wallets get
          24. Wallets with 12 words keep working: their Quantum Key comes from 32 random bytes made on the device, and the
          encrypted backup file brings it back.
        </p>
      ),
    },
    {
      h: "Moving to the next key",
      body: (
        <>
          <Flow
            nodes={[
              { t: "Key #0", s: "opens the vault" },
              { t: "ROTATE", s: "signed by key #0" },
              { t: "Key #1", s: "takes over", accent: true },
            ]}
          />
          <p>
            A phrase or a file restores the key, not the number of times it has signed. After a restore the app asks the old key
            for one last signature: the one that hands the vault to the next key.
          </p>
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
  lead: "A signature is only as strong as what it signs. Ours binds ten fields, so it cannot be moved, replayed or stretched.",
  keywords: "digest replay domain separation nonce expiry chainid abi encode",
  sections: [
    {
      h: "The message",
      body: (
        <Code label="40 signed bytes">{`data = abi.encode(MESSAGE_TAG, chainid, vault, owner, nonce)
     ‖ abi.encode(action, to, amount, keccak256(newKey), expiry)

message = keccak256(0x00 ‖ data)
        ‖ first 8 bytes of keccak256(0x01 ‖ data)

MESSAGE_TAG = keccak256("QI_QUANTUM_VAULT_V3")`}</Code>
      ),
    },
    {
      h: "What each field stops",
      body: (
        <Table
          head={["Field", "Stops"]}
          rows={[
            [<code>MESSAGE_TAG</code>, "Reuse of the signature in any other protocol or vault version"],
            [<code>chainid</code>, "Replay on another chain"],
            [<code>vault</code>, "Replay against another deployment"],
            [<code>owner</code>, "Use of the signature by anyone else"],
            [<code>nonce</code>, "Replay of an earlier signature"],
            [<code>action</code>, "Turning a cancel into a withdrawal"],
            [<code>to</code>, "Redirecting the funds"],
            [<code>amount</code>, "Changing the value"],
            [<code>newKey</code>, "Swapping in an attacker's key during a rotation"],
            [<code>expiry</code>, "Holding a signature back to use later"],
          ]}
        />
      ),
    },
    {
      h: "Same message everywhere",
      body: (
        <p>
          The app computes the message locally and the vault exposes the same computation as a view function,{" "}
          <code>messageOf(owner, nonce, request)</code>. Anyone can compare the two before signing, and anyone can recompute the
          message from a receipt afterwards.
        </p>
      ),
    },
  ],
};

const quantumVault: DocPage = {
  slug: "quantum-vault",
  title: "Quantum Vault",
  status: "Live",
  lead: "The contract behind Quantum Transfer. No admin, no upgrade path, no fees: it answers to your keys and nothing else.",
  keywords: "contract solidity interface events errors limits v3",
  sections: [
    {
      h: "Lifecycle",
      body: (
        <Steps
          items={[
            ["Open", <p><code>open(publicKey)</code> stores your 40-byte Quantum Key, with an optional deposit in the same call.</p>],
            ["Fund", <p><code>deposit()</code> or <code>depositTo(owner)</code>. Anyone may fund an open vault, except while a classical exit is waiting or executable.</p>],
            ["Spend", <p><code>quantumSend(...)</code> from your wallet, or <code>quantumSendFor(...)</code> with your wallet's EIP-712 signature through any relayer, verifies the Quantum Key signature and runs the action or skips it with a reason.</p>],
            ["Exit", <p><code>requestClassicalExit</code> and <code>executeClassicalExit</code>, the guarded way out.</p>],
          ]}
        />
      ),
    },
    {
      h: "Interface",
      body: (
        <Code label="QuantumVaultV3, solidity">{`struct Request {
    uint8 action;
    address to;
    uint256 amount;
    bytes newKey;   // ROTATE only, 40 bytes
    uint64 expiry;
}

function open(bytes calldata publicKey) external payable;
function deposit() external payable;
function depositTo(address owner) external payable;

function quantumSend(
    Request calldata request,
    bytes calldata signature
) external;

function quantumSendFor(
    address owner,
    Request calldata request,
    bytes calldata ownerSignature,
    bytes calldata signature
) external;

function requestClassicalExit(address to) external;
function executeClassicalExit() external;

function messageOf(address owner, uint256 nonce, Request calldata request)
    external view returns (bytes memory);
function sendTypedDataHash(address owner, uint256 nonce, Request calldata request)
    external view returns (bytes32);
function previewSend(address owner, Request calldata request)
    external view returns (uint8 reason);
function vaultOf(address owner) external view returns (VaultInfo memory);
function exitState(address owner) external view returns (uint8);`}</Code>
      ),
    },
    {
      h: "The verifier",
      body: (
        <p>
          Signatures are checked by the reference leanSPHINCS verifier, a separate contract with no owner. The vault accepts it
          only if its code hash is the published one, checks that once at deployment and keeps the address for good. A change in
          the scheme means a new vault version, never a switch in place.
        </p>
      ),
    },
    {
      h: "Events",
      body: (
        <Table
          head={["Event", "Emitted when"]}
          rows={[
            [<code>VaultOpened(owner, publicKey, nonce)</code>, "A vault opens with its Quantum Key"],
            [<code>Deposited(owner, from, amount)</code>, "ETH arrives, from the owner or anyone else"],
            [<code>SpendVerified(owner, nonce, action)</code>, "A Quantum Key signature passed and its nonce is used up"],
            [<code>KeyRotated(owner, publicKey)</code>, "A new Quantum Key takes over"],
            [<code>TransferredToVault(from, to, amount)</code>, "ETH moves vault to vault"],
            [<code>Withdrawn(owner, to, amount)</code>, "ETH leaves the vault"],
            [<code>SpendSkipped(owner, nonce, reason)</code>, "A verified request could not run and the ETH stays"],
            [<code>ClassicalExitRequested(owner, to, executableAt)</code>, "The wallet key alone asks for an exit"],
            [<code>ClassicalExitCancelled(owner)</code>, "A Quantum Key signature stops that exit"],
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
            [<code>EXIT_DELAY</code>, "7 days, fixed at deployment"],
            [<code>EXIT_WINDOW</code>, "7 days to execute a matured exit"],
            [<code>MAX_VAULT_BALANCE</code>, "0.05 ETH per vault"],
            [<code>MESSAGE_TAG</code>, <code>keccak256("QI_QUANTUM_VAULT_V3")</code>],
            ["EIP-712 domain", <span><code>Qi Quantum Vault</code>, version <code>3</code>, for relayed requests</span>],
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
            [<code>InvalidSignature()</code>, "The signature does not fit the key, the message or the size"],
            [<code>InvalidOwnerSignature()</code>, "A relayed request lacks a valid wallet signature"],
            [<code>InvalidKey()</code>, "A key is not 40 bytes, is the current one, or came with an action that takes none"],
            [<code>VaultExists()</code>, "The owner already has an open vault"],
            [<code>NoVault(owner)</code>, "The owner has no open vault"],
            [<code>CapExceeded(balance, cap)</code>, "The deposit would lift the vault above its cap"],
            [<code>ExitPending()</code>, "A deposit while a classical exit is waiting or executable"],
            [<code>InvalidRecipient()</code>, "A transfer or withdrawal to the zero address"],
            [<code>InvalidAmount()</code>, "A zero amount, or a recipient or amount on an action that takes none"],
            [<code>UnknownAction(action)</code>, "An action id other than 1 to 4"],
            [<code>InsufficientGas()</code>, "The payout was starved of gas; the same request can be sent again"],
            [<code>ExitNotReady(executableAt)</code>, "The exit delay has not passed yet"],
            [<code>ExitExpired(expiredAt)</code>, "The execution window has closed"],
          ]}
        />
      ),
    },
  ],
};

const classicalExit: DocPage = {
  slug: "classical-exit",
  title: "Classical exit",
  lead: "A way out that never depends on the Quantum Key, guarded so that only a Quantum Key signature can stop it.",
  keywords: "recovery timelock exit cancel lost seed",
  sections: [
    {
      h: "Why it exists",
      body: (
        <p>
          A key can be lost, and a young signature scheme can turn out to have a flaw. The classical exit lets the wallet key
          alone recover the vault: request an exit to an address, wait out the delay, then move the whole balance there inside
          the execution window. The vault closes when it completes.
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
        <KeyIdea title="Only the Quantum Key can cancel">
          A request needs only the wallet key, so it happens in public: <code>ClassicalExitRequested</code> is on chain for 7
          days before anything can move. A <code>CANCEL_EXIT</code> signed with the Quantum Key stops it. A new request replaces
          the pending one and restarts the clock. While an exit is waiting or executable, deposits are refused, so nothing new
          leaves with it. <code>exitState</code> tells a waiting exit from an executable or expired one.
        </KeyIdea>
      ),
    },
    {
      h: "Opening again",
      body: (
        <p>
          After an exit, <code>open()</code> works again for the same owner with a fresh key. The nonce keeps counting, so no
          signature made for the closed vault fits the new one.
        </p>
      ),
    },
  ],
};

const quantumReceipt: DocPage = {
  slug: "quantum-receipt",
  title: "Quantum Receipt",
  lead: "Every Quantum Transfer leaves a receipt. One that settled on chain can be verified by anyone from public data.",
  keywords: "receipt verify independent",
  sections: [
    {
      h: "What a receipt shows",
      body: (
        <Table
          head={["Field", "Meaning"]}
          rows={[
            ["Transaction", "The hash of the transaction that carried the signature"],
            ["Action", "Transfer to vault, withdraw or cancel exit, with recipient and amount"],
            ["Quantum Key", "The 40-byte public key that signed"],
            ["Signature number", "How many times this device has signed with that key"],
            ["Message", "The 40 bytes the key signed"],
            ["Signature", "6,772 bytes, verified on the device before sending and by the vault on chain"],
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
            ["Recompute the message", <p>Call <code>messageOf</code> on the vault with those fields, or compute it locally with the layout in <DocLink to="message-binding">Message binding</DocLink>.</p>],
            ["Find the key", <p>The key in force comes from the last <code>VaultOpened</code> or <code>KeyRotated</code> event before the transaction.</p>],
            ["Ask the verifier", <p>Call <code>verify(publicKey, message, signature)</code> on the verifier contract. It answers true or false and belongs to nobody.</p>],
            ["Check the nonce", <p>The <code>SpendVerified</code> event shows the nonce that this signature used up.</p>],
          ]}
        />
      ),
    },
    {
      h: "Verify Receipt in the app",
      body: (
        <>
          <p>
            Paste a transaction hash on the Verify Receipt screen, or open <code>/app/verify?tx=0x...</code>. No wallet is needed. The
            app reads the transaction, its receipt and the vault's key history from the vault's own events, rebuilds the 40-byte
            message on your device and runs the leanSPHINCS check there. Nothing is taken from our server except raw chain data.
          </p>
          <p>
            A button flips one bit of the signature, picked at random, and checks again. The answer turns to refused, which shows that
            the check is real and not a stored result.
          </p>
        </>
      ),
    },
  ],
};

const qDay: DocPage = {
  slug: "q-day-drill",
  title: "Q-Day Drill and roadmap",
  status: "Live",
  lead: "Play out a key-recovery attack against your own account, and follow the dated steps toward a same-address upgrade.",
  keywords: "q-day drill exposure readiness roadmap hegota eip-7851 eip-8151 eip-8141 migration",
  sections: [
    {
      h: "What the drill reads",
      body: (
        <Table
          head={["Read", "Why"]}
          rows={[
            ["The wallet's ETH balance", "What a key-recovery attack would move."],
            ["The wallet's transaction count", "A count above zero means a signature is on chain, and the public key can be recovered from it."],
            ["Your Quantum Vault", "ETH there needs a leanSPHINCS signature for every transfer."],
          ]}
        />
      ),
    },
    {
      h: "How it scores",
      body: (
        <>
          <p>
            The number is the share of your ETH that needs a hash-based signature to move: vault balance divided by wallet plus vault.
            It counts ETH only, and it reads the account fresh each time, through our api, without storing anything.
          </p>
          <KeyIdea title="What the drill does not claim">
            ETH in the vault has one path without the Quantum Key: the classical exit. It waits 7 days in public, and your Quantum Key
            can cancel it. The drill says so next to the vault line.
          </KeyIdea>
        </>
      ),
    },
    {
      h: "The roadmap",
      body: (
        <Table
          head={["Date", "Step"]}
          rows={[
            ["Dec 17, 2026", "Layer 1 core developers schedule EIP-7851 and EIP-8151 for Hegotá, next to EIP-8141 frame transactions. No activation date."],
            ["Dec 17, 2026", "A 2027 plan for the stack under chain 4663: a hash-based key added to the same address, leanSPHINCS leading. Each chain decides."],
            ["Dec 19, 2026", "Quantum Vault v3 checks a leanSPHINCS signature on every transfer, on chain 4663."],
            ["Dec 29, 2026", "Target for freezing the Hegotá specification."],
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
  keywords: "threat model assumptions attacks defense tested",
  sections: [
    {
      h: "Assumptions",
      body: (
        <ul>
          <li>Keccak resists preimage and second-preimage search, for quantum computers too.</li>
          <li>leanSPHINCS is as strong as its authors claim. If it is not, the wallet signature is still required.</li>
          <li>The device's random source produces an unpredictable phrase or seed.</li>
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
            ["A quantum computer derives the wallet key", "Vault spends still need the Quantum Key signature"],
            ["The Quantum Key is copied", "Vault spends still need the wallet"],
            ["A flaw in the new scheme", "The wallet signature still stands, the cap limits the amount, and the classical exit needs no Quantum Key"],
            ["Signature replay", "Ten bound fields, including chain id, vault, nonce and expiry"],
            ["One key signs too often", "Requests are counted, and the app moves on well before the limit"],
            ["The wallet key requests an exit", "A 7-day delay in public and a cancel signed by the Quantum Key"],
            ["Contract takeover", "There is no admin role and no upgrade path"],
            ["A drainer request", <>Quantum Shield reads it in plain words and marks it Blocked with the reason. See <DocLink to="quantum-shield">Quantum Shield</DocLink>.</>],
            ["A rug token", <>Quantum Check rejects it, and Quantum Shield stops the buy while it is on. See <DocLink to="quantum-check">Quantum Check</DocLink>.</>],
          ]}
        />
      ),
    },
    {
      h: "What we tested",
      body: (
        <>
          <p>
            These are our own tests, run before and after deployment. They are not an external audit, and none has been done
            yet.
          </p>
          <Table
            head={["Test", "Result"]}
            rows={[
              ["Reference signatures", "Our signer reproduces all five published signatures byte for byte"],
              ["Contract suite", "329 tests, with fuzzing and invariants"],
              ["Live run on testnet 46630", "19 of 19 checks"],
              ["Live run on chain 4663", "19 of 19 checks, with real ETH"],
              ["Refused in each live run", "A changed bit, amount or recipient, a signature for another chain, a wrong Quantum Key, a Quantum Key without the wallet, a replay, a retired key and an early exit"],
            ]}
          />
        </>
      ),
    },
    {
      h: "Scope",
      body: (
        <p>
          The quantum layer protects what sits in a Quantum Vault. Assets held at an ordinary address keep that address's
          signature math until they move into a vault, and the chain itself still relies on classical signatures. The full list
          of limits lives in the <DocLink to="/legal/risk">Risk disclosure</DocLink>.
        </p>
      ),
    },
  ],
};

const quantumStealth: DocPage = {
  slug: "quantum-stealth",
  title: "Quantum Stealth",
  status: "Live",
  lead: "Get paid at your usual address while the ETH lands on a fresh one that only you can find.",
  keywords: "privacy private payment stealth address ml-kem hybrid erc-8441 erc-5564 receive send",
  sections: [
    {
      h: "The problem",
      body: (
        <p>
          Every payment to an address adds a line to a public record: who paid, how much, and everything else that address
          holds. The chain never forgets, so a link hidden with today's math can also be recorded now and opened later by a
          quantum computer. Quantum Stealth hides who was paid with two kinds of math at once, one of them made for that day.
        </p>
      ),
    },
    {
      h: "How it flows",
      body: (
        <Steps
          items={[
            ["Turn it on", "You register one public key for your address. This is a single transaction."],
            ["Get paid", "The sender enters your usual address. Their app turns your key into a fresh address and pays it."],
            ["Announce", "The same transaction carries an encrypted note, so a payment never goes out without one."],
            ["Find", "Your app reads every note on your device and tries your keys. Only yours open."],
            ["Move on", "The payment has a one-time key that your device can derive. Use it to send the ETH where you want."],
          ]}
        />
      ),
    },
    {
      h: "Private from whom",
      body: (
        <>
          <Table
            head={["Who", "What they learn"]}
            rows={[
              ["Anyone reading the chain", "That somebody was paid, by whom and how much. Not that it was you."],
              ["The same reader with a quantum computer", "Still not that it was you, as long as ML-KEM-768 holds."],
              ["The sender", "Everything about this payment. They chose to pay you."],
              ["Anyone who sees where the ETH goes next", "That the payment was yours, if you move it to an address people connect with you."],
              ["Whoever runs the network node", "Which fresh addresses your app asks about when it reads their balance."],
              ["Our server", "Nothing from the notes: it hands the same full list to everyone. It passes on your balance reads to the node."],
            ]}
          />
          <p>That your address accepts private payments is public, because the key is registered on chain.</p>
        </>
      ),
    },
    {
      h: "Two locks on the note",
      body: (
        <>
          <p>
            The note is locked with secp256k1 and ML-KEM-768 (FIPS 203) together. Opening it without your keys takes breaking
            both. The scheme is ERC-8441, a draft standard from August 2026, used exactly as written and tested with all of its
            published vectors.
          </p>
          <p>
            The fresh address itself is an ordinary account. Its public key stays off the chain until the ETH moves, and from then
            on it has the same exposure as any other address. For ETH you want to keep behind a post-quantum signature, use
            the <DocLink to="quantum-vault">Quantum Vault</DocLink>.
          </p>
        </>
      ),
    },
    {
      h: "Private pay link",
      body: (
        <p>
          Once private receiving is on, the Receive side shows a QR code and a link of the form <code>/app/quantum?pay=0x...</code>,
          with an optional <code>&amount=</code>. It opens a private payment to you, already filled in. The link carries your
          ordinary address, so anyone who sees it learns that this address accepts private payments, which the registry shows
          anyway. Payments waiting for you are counted on the card each time you open the Quantum screen.
        </p>
      ),
    },
    {
      h: "Keys and backup",
      body: (
        <p>
          The private keys come from the same secret as your <DocLink to="quantum-key">Quantum Key</DocLink>, so your 24 words or
          your backup file bring them back, and with them every payment you have not moved yet. The app asks for that backup before
          you can turn this on.
        </p>
      ),
    },
    {
      h: "Numbers",
      body: (
        <Table
          head={["Item", "Value"]}
          rows={[
            ["Registered key", "1,250 bytes, once per address"],
            ["Note", "1,121 bytes and a one-byte tag"],
            ["Private payment", "about 100,600 gas, measured on testnet 46630"],
            ["Contracts", "The public ERC-5564 announcer and ERC-6538 registry. None of ours."],
            ["Asset", "ETH"],
          ]}
        />
      ),
    },
  ],
};

export const QUANTUM: DocPage[] = [
  quantumTransfer,
  quantumKey,
  keySchedule,
  messageBinding,
  quantumVault,
  classicalExit,
  quantumStealth,
  quantumReceipt,
  qDay,
  securityModel,
];
