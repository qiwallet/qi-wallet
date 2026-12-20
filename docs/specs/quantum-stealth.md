# Quantum Stealth: private receiving that stays private after quantum computers

Status: built, full run on testnet 46630 passed on 2026-12-20. Scheme: ERC-8441 (`schemeId` 3), a draft standard, used exactly as written.

## What it does

A recipient registers one long public key. After that, anyone can pay the recipient's ordinary address and the ETH lands on a
fresh address that only the recipient can find and spend. Nothing on chain connects the fresh address to the recipient.

The payment is announced in public so the recipient can find it. That announcement is encrypted with ML-KEM-768 and
secp256k1 together. Reading it takes breaking both, so a recording made today stays closed to a later quantum computer as long
as ML-KEM-768 holds.

## Private from whom

| | |
|---|---|
| **Private from** | anyone who reads the chain, now or later with a quantum computer: they cannot tell whose payment an announcement is |
| **Not private from** | the sender, who knows whom they paid; anyone who sees the recipient move the ETH on to a known address; whoever runs the node that answers a balance question |
| **Visible to all** | the sender's address, the amount, the time, and that the recipient accepts such payments |
| **Not quantum safe** | the fresh address itself. It is an ordinary secp256k1 account until the ETH moves on |

## Contracts

None of ours. The announcer `0x55649E01B5Df198D18D95b5cc5051630cfD45564` and the registry
`0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538` are already on chains 4663 and 46630. The sender pays and announces in one
transaction through Multicall3, so a payment is never sent without its announcement.

## Keys

Everything comes from the Quantum Key secret of the device, with HKDF-SHA256, salt `qi-wallet/stealth/v1` and info
`<label> || owner address`. Labels: `spending` and `viewing` (48 bytes, reduced into 1 to n-1) and `kem` (64 bytes). The three
are independent, as the standard requires, each wallet address has its own set, and the 24 words or the backup file bring all
of it back. Registration needs a Quantum Key that is backed up.

## Finding payments

The api serves every `schemeId` 3 announcement to everyone, in order. The app downloads the whole list and tries its own keys on
the device, so the api never learns which announcements belong to whom. A match is only a match when the derived address equals
the announced one. Amounts come from the address balance, never from the announcement.

## Rules the code keeps

- Fresh randomness for every payment; an offset outside 1 to n-1 is thrown away and drawn again.
- A malformed announcement is skipped and never stops a scan.
- A one-time key is derived in memory, checked against its address, used once and never stored or shown, because a one-time key
  together with its payment secret reveals the master spending key.
- If the recipient is not registered, the app says so and sends nothing.

## Done when

1. All official vectors of the standard pass.
2. A full run on testnet: register, pay, find, refuse a stranger's payment, move on.
3. A second device with the same secret finds the same payment.
