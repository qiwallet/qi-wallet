import { describe, expect, it } from "vitest";
import { encodeFunctionResult, getAddress, pad, parseAbi, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { getChain, type LogFilter, type LogsSource, type RawLog } from "@qi/core";
import { approvalPairs, createRadar, findPoisoning, TOPICS, type ChainReport } from "../src";
import { approvalScore, drainScore, quantumScore, buildFindings } from "../src/scores";
import { addr, FakeChain } from "./fake-chain";

const OWNER: Address = getAddress("0x7a16ff8270133f063aab6c9977183d9e72835428");
const PERMIT2: Address = getAddress("0x000000000022d473030f116ddee9f6b43ac78ba3");
const SIMPLE_7702: Address = getAddress("0xe6cae83bde06e4c305530e199d7217f42808555b");
const TOKEN = addr(0x70);
const NFT = addr(0x71);
const DRAINER = addr(0xd1);
const ABI = parseAbi([
  "function allowance(address,address) view returns (uint256)",
  "function isApprovedForAll(address,address) view returns (bool)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);
const P2 = parseAbi(["function allowance(address,address,address) view returns (uint160,uint48,uint48)"]);

const topic = (a: Address): Hex => pad(a).toLowerCase() as Hex;
let n = 0;
function log(address: Address, topics: Hex[], data: Hex = "0x"): RawLog {
  n += 1;
  return { address, topics, data, blockNumber: BigInt(n), transactionHash: pad(toHex(n), { size: 32 }), logIndex: 0 };
}

function source(byTopic: Record<string, RawLog[]>, status: "ok" | "partial" = "ok"): LogsSource {
  return {
    kind: "explorer",
    async getLogs(filter: LogFilter) {
      const key = `${filter.topics[0]}:${filter.topics[1] ?? "-"}:${filter.topics[2] ?? "-"}`;
      return { status, logs: byTopic[key] ?? [] };
    },
  };
}

function chainReport(partial: Partial<ChainReport>): ChainReport {
  return {
    chainId: 4663,
    name: "chain 4663",
    ok: true,
    nonce: 0,
    publicKeyExposed: false,
    accountType: "eoa",
    delegate: null,
    approvals: { status: "ok", items: [] },
    poisoning: { status: "ok", suspects: [] },
    ...partial,
  };
}

describe("approval pairs", () => {
  it("collects ERC-20, operator and allowance-contract approvals and ignores single NFT approvals", () => {
    const logs = [
      log(TOKEN, [TOPICS.approval, topic(OWNER), topic(DRAINER)]),
      log(TOKEN, [TOPICS.approval, topic(OWNER), topic(DRAINER)]),
      log(NFT, [TOPICS.approval, topic(OWNER), topic(DRAINER), pad("0x05")]),
      log(NFT, [TOPICS.approvalForAll, topic(OWNER), topic(DRAINER)]),
      log(PERMIT2, [TOPICS.permit2Approval, topic(OWNER), topic(TOKEN), topic(DRAINER)]),
      log(DRAINER, [TOPICS.permit2Approval, topic(OWNER), topic(TOKEN), topic(DRAINER)]),
    ];
    expect(approvalPairs(logs, PERMIT2)).toEqual([
      { kind: "erc20", token: TOKEN, spender: DRAINER },
      { kind: "nft_all", token: NFT, spender: DRAINER },
      { kind: "allowance_contract", token: TOKEN, spender: DRAINER },
    ]);
  });
});

describe("poisoning", () => {
  const FRIEND: Address = getAddress("0x5b38da6a701c568545dcfcb03fcb875f56beddc4");
  const FAKE: Address = getAddress(`0x5b38da${"1".repeat(28)}beddc4`);

  it("flags transfers from addresses that imitate a real counterparty", () => {
    const outgoing = [log(TOKEN, [TOPICS.transfer, topic(OWNER), topic(FRIEND)], toHex(5n, { size: 32 }))];
    const incoming = [log(TOKEN, [TOPICS.transfer, topic(FAKE), topic(OWNER)], toHex(0n, { size: 32 }))];
    expect(findPoisoning(OWNER, outgoing, incoming)).toEqual([{ address: FAKE, imitates: FRIEND, token: TOKEN, zeroValue: true }]);
  });

  it("flags zero-value transfers made out of the account to a look-alike", () => {
    const outgoing = [
      log(TOKEN, [TOPICS.transfer, topic(OWNER), topic(FRIEND)], toHex(5n, { size: 32 })),
      log(TOKEN, [TOPICS.transfer, topic(OWNER), topic(FAKE)], toHex(0n, { size: 32 })),
    ];
    expect(findPoisoning(OWNER, outgoing, [])).toHaveLength(1);
  });

  it("ignores ordinary incoming transfers", () => {
    const outgoing = [log(TOKEN, [TOPICS.transfer, topic(OWNER), topic(FRIEND)], toHex(5n, { size: 32 }))];
    const incoming = [log(TOKEN, [TOPICS.transfer, topic(DRAINER), topic(OWNER)], toHex(9n, { size: 32 }))];
    expect(findPoisoning(OWNER, outgoing, incoming)).toEqual([]);
  });
});

describe("scores", () => {
  it("rates key exposure by the number of chains", () => {
    expect(quantumScore([chainReport({})])).toBe(25);
    expect(quantumScore([chainReport({ nonce: 3, publicKeyExposed: true })])).toBe(60);
    expect(quantumScore([chainReport({ nonce: 3, publicKeyExposed: true }), chainReport({ chainId: 1, nonce: 1, publicKeyExposed: true })])).toBe(70);
    expect(quantumScore([chainReport({ accountType: "contract" })])).toBe(20);
    expect(quantumScore([chainReport({ accountType: "delegated", nonce: 2, publicKeyExposed: true })])).toBe(70);
  });

  it("puts an unknown delegate at the top of the drain score", () => {
    expect(drainScore([chainReport({ accountType: "delegated", delegate: { address: DRAINER, known: false, label: null } })])).toBe(100);
    expect(drainScore([chainReport({})])).toBe(0);
  });

  it("weighs approvals by amount and spender", () => {
    const items = [
      { token: TOKEN, symbol: "T", decimals: 18, spender: DRAINER, kind: "erc20" as const, amount: "unlimited", knownSpender: false },
      { token: TOKEN, symbol: "T", decimals: 18, spender: PERMIT2, kind: "erc20" as const, amount: "unlimited", knownSpender: true },
      { token: NFT, symbol: null, decimals: null, spender: DRAINER, kind: "nft_all" as const, amount: "all", knownSpender: false },
    ];
    const chains = [chainReport({ approvals: { status: "ok", items } })];
    expect(approvalScore(chains)).toBe(65);
    expect(drainScore(chains)).toBe(45);
    const codes = buildFindings(chains).map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(["approval_unlimited_unknown", "approval_nft_all_unknown", "approval_unlimited_known"]));
  });
});

describe("radar end to end (fake chains)", () => {
  const chain4663 = getChain(4663)!;
  const chain1 = getChain(1)!;

  it("reports nonce, account type, approvals and the api.md shape", async () => {
    const fake = new FakeChain();
    fake.nonce.set(OWNER.toLowerCase(), 12);
    fake.on(TOKEN, toFunctionSelector("allowance(address,address)"), () => encodeFunctionResult({ abi: ABI, functionName: "allowance", result: 2n ** 256n - 1n }));
    fake.on(TOKEN, toFunctionSelector("symbol()"), () => encodeFunctionResult({ abi: ABI, functionName: "symbol", result: "USDG" }));
    fake.on(TOKEN, toFunctionSelector("decimals()"), () => encodeFunctionResult({ abi: ABI, functionName: "decimals", result: 6 }));
    fake.on(NFT, toFunctionSelector("isApprovedForAll(address,address)"), () => encodeFunctionResult({ abi: ABI, functionName: "isApprovedForAll", result: false }));
    fake.on(PERMIT2, toFunctionSelector("allowance(address,address,address)"), () => encodeFunctionResult({ abi: P2, functionName: "allowance", result: [0n, 0, 0] }));

    const logs = source({
      [`${TOPICS.approval}:${topic(OWNER)}:-`]: [log(TOKEN, [TOPICS.approval, topic(OWNER), topic(DRAINER)])],
      [`${TOPICS.approvalForAll}:${topic(OWNER)}:-`]: [log(NFT, [TOPICS.approvalForAll, topic(OWNER), topic(DRAINER)])],
      [`${TOPICS.permit2Approval}:${topic(OWNER)}:-`]: [log(PERMIT2, [TOPICS.permit2Approval, topic(OWNER), topic(TOKEN), topic(DRAINER)])],
    });
    const radar = createRadar({ chains: [{ chain: chain4663, client: fake.client(4663), logs }] });
    const report = await radar.check(OWNER.toLowerCase() as Address);
    expect(report.address).toBe(OWNER);
    const c = report.chains[0]!;
    expect(c).toMatchObject({ chainId: 4663, name: "chain 4663", ok: true, nonce: 12, publicKeyExposed: true, accountType: "eoa", delegate: null });
    expect(c.approvals).toEqual({
      status: "ok",
      items: [{ token: TOKEN, symbol: "USDG", decimals: 6, spender: DRAINER, kind: "erc20", amount: "unlimited", knownSpender: false }],
    });
    expect(c.poisoning).toEqual({ status: "ok", suspects: [] });
    expect(report.findings).toContainEqual({ code: "quantum_key_exposed", severity: "attention", category: "quantum", params: { chains: "4663" } });
    expect(report.scores).toEqual({ quantum: 60, drain: 20, approval: 25 });
    expect(report.partial).toBe(false);
  });

  it("detects EIP-7702 delegation and tells known from unknown delegates", async () => {
    const known = new FakeChain();
    known.code.set(OWNER.toLowerCase(), `0xef0100${SIMPLE_7702.slice(2).toLowerCase()}`);
    const unknown = new FakeChain();
    unknown.code.set(OWNER.toLowerCase(), `0xef0100${DRAINER.slice(2).toLowerCase()}`);
    const radar = createRadar({
      chains: [
        { chain: chain4663, client: known.client(4663), logs: null },
        { chain: chain1, client: unknown.client(1), logs: null },
      ],
    });
    const report = await radar.check(OWNER);
    expect(report.chains[0]?.delegate).toEqual({ address: SIMPLE_7702, known: true, label: "reference 7702 account" });
    expect(report.chains[1]?.delegate).toEqual({ address: DRAINER, known: false, label: null });
    expect(report.chains.every((c) => c.accountType === "delegated")).toBe(true);
    expect(report.findings).toContainEqual({ code: "delegation_unknown", severity: "blocked", category: "drain", params: { chains: "1" } });
    expect(report.scores.drain).toBe(100);
  });

  it("returns partial results inside the budget when a chain is slow or down", async () => {
    const fast = new FakeChain();
    const slow = new FakeChain();
    slow.delayMs = 2000;
    const down = new FakeChain();
    down.fail = true;
    const radar = createRadar({
      chainTimeoutMs: 300,
      chains: [
        { chain: chain4663, client: fast.client(4663), logs: null },
        { chain: chain1, client: slow.client(1), logs: null },
        { chain: getChain(8453)!, client: down.client(8453), logs: null },
      ],
    });
    const started = Date.now();
    const report = await radar.check(OWNER);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(report.chains.map((c) => c.ok)).toEqual([true, false, false]);
    expect(report.partial).toBe(true);
    expect(report.chains[0]?.approvals.status).toBe("unavailable");
    expect(report.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["chain_unavailable", "approvals_unavailable", "poisoning_unavailable"]));
  });

  it("marks a capped history as partial", async () => {
    const fake = new FakeChain();
    const radar = createRadar({ chains: [{ chain: chain4663, client: fake.client(4663), logs: source({}, "partial") }] });
    const report = await radar.check(OWNER);
    expect(report.chains[0]?.approvals.status).toBe("partial");
    expect(report.findings.map((f) => f.code)).toContain("approvals_partial");
  });
});
