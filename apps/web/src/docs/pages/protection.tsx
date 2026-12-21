import type { DocPage } from "../types";
import { Code, DocLink, KeyIdea, States, Table } from "../ui";

const quantumShield: DocPage = {
  slug: "quantum-shield",
  title: "Quantum Shield",
  status: "Live",
  lead: "Paste any request and it is decoded into plain language and judged by rules. Deny by default, with a reason for every block.",
  keywords: "firewall drain approval permit signature rules decode phishing",
  sections: [
    {
      h: "Three states",
      body: (
        <>
          <States />
          <p>
            Each state has its own shape: a circle, a triangle and an octagon. The meaning survives without color, so it reads
            the same for color-blind users, in bright sunlight and in any theme.
          </p>
        </>
      ),
    },
    {
      h: "What it reads",
      body: (
        <Table
          head={["Request", "Decoded as"]}
          rows={[
            ["Transactions", "ETH and token transfers, allowances, all-items operator grants, Quantum Vault actions, contract calls, deployments, batches"],
            ["Typed signatures", "Permits, signed allowances and transfers, marketplace orders, other structured data"],
            ["Messages", "Readable text, sign-in messages and raw hex"],
            ["Account delegation", "Authorizations that hand an account's code to a contract, and their removal"],
          ]}
        />
      ),
    },
    {
      h: "The rule set",
      body: (
        <>
          <p>A selection of the rules, each with a stable code that the app turns into plain words.</p>
          <Table
            head={["Rule", "Decision"]}
            rows={[
              [<code>rule_unlimited_approval</code>, "Blocked. Allowances are exact amounts, never unlimited."],
              [<code>rule_spender_not_allowed</code>, "Blocked. An allowance to a spender that is not verified."],
              [<code>rule_approve_zero</code>, "Safe. Removing a permission is always allowed."],
              [<code>rule_operator_not_registry</code>, "Blocked. An all-items operator outside the registry."],
              [<code>rule_transfer_from_self</code>, "Blocked. A contract pulling tokens out of your own account."],
              [<code>rule_recipient_lookalike</code>, "Blocked. The recipient imitates a contact, one of your accounts, or any address this device paid before (Poison Guard)."],
              [<code>rule_recipient_unknown</code>, "Blocked in strict mode, needs attention in normal mode."],
              [<code>rule_permit_spender_not_allowed</code>, "Blocked. A permit signature for an unverified spender."],
              [<code>rule_vault_exit_foreign</code>, "Blocked. A request to empty your Quantum Vault to an address that is not yours."],
              [<code>rule_marketplace_order</code>, "Needs attention or blocked, depending on what the order gives away."],
              [<code>rule_siwe_domain_mismatch</code>, "Blocked. A sign-in message written for another site."],
              [<code>rule_blind_signature</code>, "Blocked. Unreadable hex that could hide anything."],
              [<code>rule_delegatecall</code>, "Blocked. Running foreign code with your account's authority."],
              [<code>rule_delegate_unknown</code>, "Blocked. Handing your account to an unknown contract."],
              [<code>rule_authorization_all_chains</code>, "Needs attention. A delegation valid on every chain at once."],
            ]}
          />
        </>
      ),
    },
    {
      h: "Every block has a way forward",
      body: (
        <KeyIdea title="A refusal is a reason plus a next step">
          The decision carries a reason code and a next-step code: approve the exact amount, add the address and let it mature,
          check the domain, ask the site for a readable message. You always know why, and what to do instead.
        </KeyIdea>
      ),
    },
    {
      h: "On and off",
      body: (
        <>
          <p>
            Quantum Shield is on by default. One switch, in Settings and on the Shield screen, turns it off and on again.
            The choice stays on your device.
          </p>
          <Table
            head={["", "On", "Off"]}
            rows={[
              ["Quantum Trade", "A buy that fails Quantum Check is stopped", "The verdict is shown, the buy goes through"],
              ["Quantum Transfer", "A look-alike recipient waits for your confirmation", "A look-alike recipient is marked, not held"],
              ["Requests", "Read in plain words", "Read in plain words"],
            ]}
          />
        </>
      ),
    },
  ],
};

const quantumCheck: DocPage = {
  slug: "quantum-check",
  title: "Quantum Check",
  status: "Live",
  lead: "A token is judged before you swap. Ten checks, a versioned rule set and one law: if a mandatory check cannot run, the answer is reject.",
  keywords: "token risk honeypot rug tax holders proxy owner scanner",
  sections: [
    {
      h: "The ten checks",
      body: (
        <Table
          head={["Check", "What it looks at"]}
          rows={[
            [<code>code_present</code>, "There is real contract code at the address"],
            [<code>main_asset</code>, "Known main assets skip straight to a pass"],
            [<code>template</code>, "Bytecode compared with the official launch templates"],
            [<code>proxy</code>, "Upgradeable proxies, beacons and minimal proxies, so the code cannot be swapped later"],
            [<code>owner</code>, "Whether an owner or admin role is still active"],
            [<code>selectors</code>, "Dangerous functions: mint, blacklist, fee setters, pause, transaction limits"],
            [<code>honeypot</code>, "A simulated buy and sell, with everything a trade loses to the token and its pool measured against a 10% limit"],
            [<code>holders</code>, "Top ten holders above 30%, excluding pools, launch contracts and burn addresses"],
            [<code>snipe_exemptions</code>, "How many wallets were exempted from the launch's anti-snipe tax"],
            [<code>clone_ticker</code>, "Tickers that copy a known asset"],
          ]}
        />
      ),
    },
    {
      h: "Fail closed",
      body: (
        <KeyIdea title="Silence is never safe">
          Each check returns pass, fail, warn, unavailable or skipped. A mandatory check that comes back unavailable turns the
          verdict into reject, exactly like a fail. An error anywhere in the engine is a reject too.
        </KeyIdea>
      ),
    },
    {
      h: "Launchpad tokens and manual deploys",
      body: (
        <>
          <p>
            A token whose bytecode matches an official launch template byte for byte, and whose launch factory confirms it on
            chain, is a launchpad token. Its code is known, so the contract checks pass at once. A token whose launch event
            from a known launch factory is in our index counts as a launchpad token too; its contract checks are measured and
            shown as warn.
          </p>
          <Table
            head={["", "Launchpad token", "Manual deploy"]}
            rows={[
              ["Contract checks", "Covered by the template", "Every check mandatory"],
              ["Holders, exemptions, ticker", "Measured and shown as warn", "Mandatory, a fail blocks"],
              ["Honeypot simulation", "A measured trap blocks", "A measured trap blocks"],
              ["Verdict", "Safe or needs attention", "Safe, needs attention or blocked"],
            ]}
          />
          <p>
            Distribution is still measured for every token, since large rugs can use perfectly ordinary code. On a launchpad
            token it is information to weigh, not a wall.
          </p>
        </>
      ),
    },
    {
      h: "Versions and caching",
      body: (
        <Table
          head={["Setting", "Value"]}
          rows={[
            ["Rule version", <code>2026.12.5</code>],
            ["Result cache", "60 seconds at most"],
            ["Tax limit", "10%"],
            ["Top-ten holder limit", "30%"],
          ]}
        />
      ),
    },
  ],
};

const quantumRadar: DocPage = {
  slug: "quantum-radar",
  title: "Quantum Radar",
  status: "Live",
  lead: "Paste any address and see how exposed it is to quantum computers, to drainers and to stale permissions. No connect, no signature.",
  keywords: "radar scan exposure score approvals delegation live feed",
  sections: [
    {
      h: "Three scores",
      body: (
        <p>
          Each score runs from 0, the best, to 100, the worst. The weights below are the public method; they change only with a
          documented version. A low score is shown only when every network was read; when part of the data did not arrive, the
          app says Not read instead.
        </p>
      ),
    },
    {
      h: "Quantum score",
      body: (
        <Table
          head={["Finding", "Weight"]}
          rows={[
            ["Contract account on every chain checked", "20"],
            ["Public key not exposed yet (no outgoing transaction)", "25"],
            ["Public key exposed on one chain", "60"],
            ["Each further chain with an exposed key", "+10, up to 90"],
            ["Account delegated to a contract", "+10"],
          ]}
        />
      ),
    },
    {
      h: "Drain score",
      body: (
        <Table
          head={["Finding", "Weight"]}
          rows={[
            ["Delegation to an unknown contract", "100"],
            ["Delegation to a known contract", "15"],
            ["Each unlimited allowance to an unknown spender", "20, up to 60"],
            ["Each all-items operator that is unknown", "25, up to 50"],
            ["Address-poisoning traces", "20"],
          ]}
        />
      ),
    },
    {
      h: "Approval score",
      body: (
        <Table
          head={["Permission", "Unknown spender", "Known spender"]}
          rows={[
            ["Unlimited allowance", "25", "10"],
            ["Limited allowance", "8", "2"],
            ["All-items operator", "30", "10"],
          ]}
        />
      ),
    },
    {
      h: "Live feed",
      body: (
        <Table
          head={["Kind", "Meaning"]}
          rows={[
            [<code>exposed</code>, "An ordinary account just signed. Its public key is now on chain."],
            [<code>smart-account</code>, "A transaction sent to one of the chain's account-abstraction entry points."],
            [<code>deploy</code>, "A new contract was created."],
            [<code>quantum</code>, "A Quantum Vault event: a vault opened, a key rotated, a transfer settled or a withdrawal."],
          ]}
        />
      ),
    },
  ],
};

const addressPoisoning: DocPage = {
  slug: "address-poisoning",
  title: "Address poisoning defense",
  lead: "Attackers send dust from addresses that look like ones you know, hoping you copy the wrong one later. Qi Wallet compares the parts people actually read.",
  keywords: "poisoning lookalike dust zero value address book",
  sections: [
    {
      h: "How a look-alike is found",
      body: (
        <>
          <p>
            People check the start and the end of an address. A candidate counts as a look-alike when it shares at least four
            leading and four trailing hex characters with an address you already use, yet is a different address.
          </p>
          <Code label="example">{`known      0x7a3F 1c0e … 52d8 c91E   address book
candidate  0x7a3F 9b4d … 0a77 c91E   incoming dust

prefix 4   suffix 4   same address: no   ->  look-alike`}</Code>
        </>
      ),
    },
    {
      h: "What happens next",
      body: (
        <ul>
          <li>Quantum Shield blocks a send to a look-alike with <code>rule_recipient_lookalike</code>.</li>
          <li>Zero-value transfers are hidden from your history, so the bait never shows up as something to copy.</li>
          <li>Quantum Radar adds 20 to the drain score when it finds poisoning traces. See <DocLink to="quantum-radar">Quantum Radar</DocLink>.</li>
        </ul>
      ),
    },
  ],
};

export const PROTECTION: DocPage[] = [quantumShield, quantumCheck, quantumRadar, addressPoisoning];
