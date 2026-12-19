import type { LegalPath } from "../lib/router";

export type Block = string | { list: string[] } | { table: string[][] };
export type Section = { h: string; body: Block[] };
export type LegalDoc = { title: string; short: string; intro: string; sections: Section[] };

export const UPDATED = "December 19, 2026";

export const DOCS: Record<LegalPath, LegalDoc> = {
  "/legal/terms": {
    title: "Terms of Use",
    short: "Terms",
    intro:
      "These Terms of Use govern your access to and use of the Qi Wallet website, the Qi Wallet web app and every related service (together, \"Qi Wallet\", \"we\", \"us\"). By using Qi Wallet you agree to these Terms. If you do not agree, do not use Qi Wallet.",
    sections: [
      {
        h: "1. What Qi Wallet is",
        body: [
          "Qi Wallet is non-custodial software. It helps you read, check and sign blockchain transactions from a wallet you control. We never hold your private keys, recovery phrases, quantum keys, passkeys or funds, and we cannot move, freeze or recover them. A wallet you create or import in the app is sealed with your password and stays in your browser on that device; our servers never receive it.",
          "Transactions you approve are executed by smart contracts on public blockchains that no one, including us, can reverse.",
        ],
      },
      {
        h: "2. Eligibility",
        body: [
          "You must be at least 18 years old and able to enter into a binding agreement. You may not use Qi Wallet if you are subject to sanctions, located in a sanctioned or embargoed territory, or prohibited from using it by the laws that apply to you. You are responsible for complying with those laws.",
        ],
      },
      {
        h: "3. Your keys and your responsibilities",
        body: [
          { list: [
            "Keep your wallet keys, recovery phrase, quantum key backup and passkeys safe. Anyone who obtains them may be able to move your assets.",
            "Check every address, amount and network before you sign. Signed transactions are final.",
            "Keep your device and browser secure and up to date.",
            "Export and store an encrypted backup of your quantum keys. Clearing your browser data deletes keys stored on that device.",
          ] },
        ],
      },
      {
        h: "4. Quantum features",
        body: [
          "Quantum Transfer and Quantum Vault rely on a hash-based Quantum Key next to your wallet key. If the recovery phrase or backup file of your Quantum Key is lost, a vault can only be emptied through the classical exit after its public timelock.",
          "Quantum features may be released in stages, on test networks first, and may carry limits such as a maximum vault balance. Quantum Staking is planned and is not available yet.",
        ],
      },
      {
        h: "5. Tokens, trading and Quantum Check",
        body: [
          "Quantum Trade displays tokens created by third parties on a public launchpad. A token appearing in Qi Wallet is not an endorsement. Quantum Check, Quantum Radar, Quantum Shield and Qi Mind produce automated information from public data and software rules. They can be wrong or incomplete and do not replace your own judgment.",
          "Trades, bridges and swaps are executed by third-party smart contracts and services that we do not control. Network fees, launchpad fees, creator taxes and price movement apply.",
        ],
      },
      {
        h: "6. No advice",
        body: ["Nothing in Qi Wallet is financial, investment, legal, tax or other professional advice. You alone decide whether a transaction is right for you."],
      },
      {
        h: "7. QIW, perks and events",
        body: [
          "QIW, Quantum Staking, perks and community events such as Quantum Invite are offered as features of the product. We may change, pause or end them at any time. Nothing in Qi Wallet promises a profit, a return or any future price of any token. Rewards under Quantum Rewards are discretionary, are made only on the terms in section 8 and carry no promise of value.",
        ],
      },
      {
        h: "8. Quantum Rewards",
        body: [
          "Quantum Rewards is a promotional campaign run by us. 10,000,000 QIW, 1% of the fixed supply, is set aside for it as a disclosed allocation: 7,000,000 QIW for volume rounds and 3,000,000 QIW for Quantum Staking, which is not available yet. We may add to the allocation.",
          { list: [
            "Eligibility. Only trades made through Quantum Trade and ETH bridged in through Quantum Swap in Qi Wallet count, and only once we have verified them on chain within a round's window. You must also meet section 2 and the minimum volume and ranking rules published for the round.",
            "Discretionary distribution. Rewards are distributed at our discretion from the disclosed allocation after each round closes, from a team multisig whose address we publish before the first payout. Standings, shares and estimates shown in Qi Wallet are informational until a round is final.",
            "Changes and abuse. We may change, pause or end any round, change its pool or rules, and exclude any activity we consider abusive, including wash trading, self-trading between linked wallets, splitting activity across many wallets and automated loops. To the extent permitted by law, our decisions on eligibility and amounts are final.",
            "No purchase return and no promise of value. A reward is a promotional distribution, not a return on any purchase, deposit, fee or trade. QIW carries no promise of value, and a reward may be worth little or nothing when you receive it or later.",
            "Taxes. You are responsible for reporting and paying any taxes that apply to rewards you receive.",
            "Where you live. Quantum Rewards may be restricted or unavailable where the laws that apply to you do not allow it. We may withhold a reward where we believe paying it would break the law.",
          ] },
        ],
      },
      {
        h: "9. Prohibited use",
        body: [
          { list: [
            "Breaking any law or regulation, including sanctions and anti-money-laundering laws.",
            "Attacking, overloading or interfering with Qi Wallet, its servers or its users.",
            "Using Qi Wallet to deceive, impersonate or defraud anyone.",
            "Copying, scraping or reselling Qi Wallet data or services in bulk without our permission.",
          ] },
        ],
      },
      {
        h: "10. Intellectual property",
        body: [
          "The Qi Wallet name, logo, the Qi Display typeface, the interface and the content of Qi Wallet belong to us. We grant you a personal, revocable, non-transferable license to use Qi Wallet as intended. All other names and marks belong to their respective owners; Qi Wallet is an independent project and is not affiliated with, endorsed by or sponsored by any third party.",
        ],
      },
      {
        h: "11. Availability and changes",
        body: ["We may add, change, suspend or remove any part of Qi Wallet at any time, with or without notice. Public blockchains, networks and third-party services may be unavailable for reasons outside our control."],
      },
      {
        h: "12. Disclaimer of warranties",
        body: [
          "Qi Wallet is provided \"as is\" and \"as available\". To the fullest extent permitted by law we disclaim all warranties, express or implied, including merchantability, fitness for a particular purpose, accuracy and non-infringement. Cryptographic software and smart contracts are complex and may contain errors.",
        ],
      },
      {
        h: "13. Limitation of liability",
        body: [
          "To the fullest extent permitted by law, we are not liable for any indirect, incidental, special, consequential or punitive damages, or for any loss of assets, profits, data or goodwill, arising from your use of Qi Wallet, from blockchain or network events, or from third-party services. Where liability cannot be excluded, it is limited to the greater of the fees you paid us in the twelve months before the claim or one hundred US dollars.",
        ],
      },
      {
        h: "14. Indemnity",
        body: ["You agree to indemnify us against claims, losses and costs arising from your breach of these Terms or your misuse of Qi Wallet."],
      },
      {
        h: "15. Changes to these Terms",
        body: ["We may update these Terms. The date at the top shows the latest version. Continuing to use Qi Wallet after an update means you accept the updated Terms."],
      },
      {
        h: "16. Governing law",
        body: ["These Terms are governed by the laws of the jurisdiction in which the operator of Qi Wallet is established, without regard to its conflict of laws rules. If any part of these Terms is found unenforceable, the rest remains in effect."],
      },
      {
        h: "17. Contact",
        body: ["Questions about these Terms can be sent to our official account on X, @qiwallet."],
      },
    ],
  },
  "/legal/privacy": {
    title: "Privacy Policy",
    short: "Privacy",
    intro:
      "Qi Wallet is built to need as little about you as possible. You do not create an account with us, and we never ask for your name, email or phone number. This policy explains the little we do process and why.",
    sections: [
      {
        h: "1. Data that stays on your device",
        body: [
          "Your settings, transaction history, address book, quantum keys, passkey identifier and app lock preferences are stored in your browser on your device. They are not sent to our servers. You can delete them at any time from Settings or by clearing your browser data.",
          "Quantum keys are generated on your device. Backups are encrypted on your device before you export them.",
          "The Qi Wallet browser extension keeps your wallet, sealed with your password, your connected sites and your activity in the extension's own storage on your device. Removing the extension deletes them.",
        ],
      },
      {
        h: "2. Data our servers process",
        body: [
          { list: [
            "Public blockchain data. When you check an address, open a token or view balances, our servers read public blockchain data for that address or token to answer the request. Addresses you check are not stored with any identifying data.",
            "Browser extension. To show balances and send transactions, the extension sends your wallet address, the blockchain reads a connected site asks for, and the transactions you signed to our servers, which pass them to the network. It does not send us the sites you visit or anything on their pages, and requests are judged on your device. Data handled by the extension is used only to run the wallet, in line with the user data policy of the browser's web store, including its Limited Use requirements.",
            "Technical data. Our hosting provider processes your IP address to deliver the site and to apply rate limits. Our request logs record the route, status and duration of a request, never the address you checked.",
            "Qi Mind. When you ask Qi Mind a question, the text of the open conversation is sent through our servers to an AI model provider to write the answer, together with public market data from our index. A pasted address or signing request is checked by our own services first. We do not store the conversation or write its text to our logs; it stays in your open browser tab until you close it or start a new chat. Do not paste a recovery phrase, private key or password into Qi Mind.",
            "Bridge requests. When you request a Quantum Swap quote, the amount, the networks and your wallet address are sent to the bridge service that prices and executes the transfer.",
            "Quantum Invite. If you join Quantum Invite, we store your invite code, a one-way digest of your wallet address and the code that invited you. The signature that proves you control the address is checked when you join and is not kept.",
            "Quantum Rewards. When a trade or bridge move made in Qi Wallet is reported for Quantum Rewards, we store its transaction hash or bridge request id, the address credited, the verified volume and the time. For each Quantum Swap quote we keep the request id, the recipient and the quoted amount for 48 hours so a completed move can be matched. The public leaderboard shows a shortened form of the address; full addresses are kept to send payouts and are not written to our request logs.",
          ] },
        ],
      },
      {
        h: "3. What we never do",
        body: [{ list: ["Sell or rent your data.", "Show ads or use advertising trackers.", "Use third-party analytics or tracking pixels.", "Ask for your recovery phrase or private key, or receive it. What you type on the import screen of the app or the extension stays on your device."] }],
      },
      {
        h: "4. Third parties",
        body: [
          "Qi Wallet relies on a hosting provider, blockchain node providers, a bridge service, an AI model provider for Qi Mind and the wallet you connect. Token logos are chosen by token creators and may load from third-party image hosts, which can see your IP address when your browser fetches them. Each of these parties handles data under its own policies.",
        ],
      },
      {
        h: "5. Retention",
        body: ["Request logs are kept only as long as needed to operate and secure the service. Quantum Invite and Quantum Rewards records are kept for the duration of the event or campaign and a reasonable period after it. Data on your device stays until you delete it."],
      },
      {
        h: "6. Your rights",
        body: ["Depending on where you live, you may have rights to access, correct or delete personal data and to object to its processing. Contact us to exercise them. Data stored only on your device is already fully under your control."],
      },
      {
        h: "7. International processing",
        body: ["Our servers and providers may be located outside your country, including in Singapore. We use providers that protect data with appropriate safeguards."],
      },
      {
        h: "8. Security",
        body: ["We use encrypted connections, rate limits and minimal logging. No system is perfectly secure, so please protect your device and your keys."],
      },
      {
        h: "9. Children",
        body: ["Qi Wallet is not intended for anyone under 18, and we do not knowingly process their data."],
      },
      {
        h: "10. Changes and contact",
        body: ["We may update this policy and will change the date at the top when we do. Questions can be sent to our official account on X, @qiwallet."],
      },
    ],
  },
  "/legal/cookies": {
    title: "Cookie Policy",
    short: "Cookies",
    intro:
      "Qi Wallet does not use advertising or analytics cookies. It uses your browser's storage so the app works and remembers your choices. This page lists what is stored and why.",
    sections: [
      {
        h: "1. Essential storage",
        body: [
          "Needed for Qi Wallet to work and to keep you safe. It cannot be switched off inside the app, but you can clear it in your browser.",
          { table: [
            ["Item", "Purpose", "Duration"],
            ["qi-consent", "Remembers your storage choice", "Until you change it"],
            ["qi-launched", "Plays the app opening animation once per visit", "Session"],
            ["App data", "Settings, history, address book, quantum keys, passkey identifier, app lock", "Until you reset the app"],
          ] },
        ],
      },
      {
        h: "2. Preference storage",
        body: [
          "Only stored if you accept all or switch preferences on.",
          { table: [
            ["Item", "Purpose", "Duration"],
            ["qi-ref", "Remembers the invite link you arrived with", "Until you clear it"],
            ["qi-ref-pending", "Holds an invite code until you make your choice", "Session"],
          ] },
        ],
      },
      {
        h: "3. Managing your choice",
        body: [
          "Use Cookie settings in the footer to change your choice at any time. You can also clear site data in your browser settings. Clearing site data deletes quantum keys stored on that device, so export an encrypted backup first.",
        ],
      },
      {
        h: "4. Third-party content",
        body: ["Token logos may be loaded from third-party image hosts chosen by token creators. Those hosts may set or read their own storage under their own policies."],
      },
    ],
  },
  "/legal/risk": {
    title: "Risk Disclosure",
    short: "Risk",
    intro:
      "Using crypto assets and blockchain software carries real risk, including the loss of everything you put in. Read this page before you use Qi Wallet and only use funds you can afford to lose.",
    sections: [
      {
        h: "1. Market risk",
        body: ["Crypto asset prices are highly volatile and can fall to zero. Launchpad tokens are especially risky: anyone can create one, and many lose most or all of their value."],
      },
      {
        h: "2. Smart contract risk",
        body: ["Smart contracts, including the Quantum Vault and every third-party contract you interact with, may contain bugs or be exploited. Unless we publish an audit report for a contract, assume it has not been independently audited. Beta limits such as deposit caps may apply."],
      },
      {
        h: "3. Cryptography risk",
        body: [
          "Quantum Transfer combines a hash-based signature with your wallet's ECDSA signature. The hash-based scheme, leanSPHINCS v0.1, is new: its authors are still having it reviewed and advise against relying on it in production, and it may change. Qi Wallet therefore keeps your wallet signature required and limits each vault. One key may serve a limited number of signatures; Qi Wallet counts them and moves to a new key in time. The progress of quantum computing is uncertain, and the outer transaction and the networks themselves still rely on classical signatures.",
        ],
      },
      {
        h: "4. Key loss",
        body: ["If you lose your wallet keys, your recovery phrase or your quantum key backup, we cannot recover them. A vault without its quantum key can only be emptied through the classical exit after its timelock. Clearing your browser data or using Reset app data removes a wallet created or imported in the app; only its recovery phrase, private key or backup file brings it back."],
      },
      {
        h: "5. Wallet in the browser",
        body: ["A wallet created or imported in the app keeps its key in your browser, sealed with your password, and holds it in memory only while unlocked. Malware on your device, a malicious browser extension or a compromised copy of the site could still reach it. Use a strong password, lock the wallet when you are done, and keep larger amounts in a hardware wallet or a dedicated wallet extension."],
      },
      {
        h: "6. Network risk",
        body: ["Blockchains and their operators can experience outages, congestion, reorganizations and fee spikes. The network's sequencer can delay or filter transactions. Bridges between networks add their own technical and counterparty risks."],
      },
      {
        h: "7. Information risk",
        body: ["Quantum Check, Quantum Radar, Quantum Shield and Qi Mind are automated tools. They catch many known patterns but cannot detect every scam, cannot stop a developer from selling and cannot stop a price from falling."],
      },
      {
        h: "8. Phishing",
        body: ["Only use Qi Wallet from its official address and official X account. Nobody from Qi Wallet will ever ask for your recovery phrase, private key or quantum key backup, in chat, by message or on a call, and no real support agent will either. The only place to type a recovery phrase is the import screen inside the app at qiwallet.tech/app."],
      },
      {
        h: "9. Regulatory risk",
        body: ["Laws on crypto assets differ by country and change often. New rules may limit or end your ability to use some features or assets."],
      },
      {
        h: "10. No guarantees",
        body: ["QIW, Quantum Staking, Quantum Rewards, perks and events carry no promise of value or return. Quantum Rewards distributions are discretionary and may be changed, paused or ended under the Terms of Use. Nothing in Qi Wallet is advice."],
      },
    ],
  },
};
