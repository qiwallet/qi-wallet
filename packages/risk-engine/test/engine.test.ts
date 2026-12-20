import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeFunctionResult, getAddress, keccak256, pad, parseAbi, toFunctionSelector, toHex, zeroAddress, type Abi, type Address, type Hex } from "viem";
import type { HolderBalance, LogsSource, RawLog } from "@qi/core";
import { createRiskEngine, ENGINE_CONFIG } from "../src";
import { SLOTS } from "../src/checks";
import { TRANSFER_TOPIC } from "../src/holders";
import probe from "../probe/transfer-probe.json" with { type: "json" };
import { addr, FakeChain } from "./fake-chain";

const SUPPLY = 1_000_000_000n * 10n ** 18n;
const TOKEN = addr(0x7000);
const POOL_MANAGER = ENGINE_CONFIG.poolManager;
const ERC20 = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function owner() view returns (address)",
  "function curve() view returns (address)",
  "function token() view returns (address)",
  "function graduated() view returns (bool)",
  "function feeBps() view returns (uint256)",
  "function creatorTaxBps() view returns (uint256)",
  "function currentSnipeTaxBps(address) view returns (uint256)",
]);

const sel = (sig: string): Hex => toFunctionSelector(sig);

/** Synthetic runtime code that exposes the given selectors to the PUSH4 scan. */
function code(signatures: string[], extra = ""): Hex {
  return `0x6080${signatures.map((s) => `63${sel(s).slice(2)}`).join("57")}${extra}00` as Hex;
}

interface TokenSetup {
  address?: Address;
  symbol?: string;
  name?: string;
  signatures?: string[];
  owner?: Address | null;
  probe?: { sentOk: boolean; returnOk: boolean; received: bigint; returned: bigint } | null;
  poolBalance?: bigint;
}

function token(chain: FakeChain, setup: TokenSetup = {}): Address {
  const address = setup.address ?? TOKEN;
  const signatures = setup.signatures ?? ["transfer(address,uint256)", "balanceOf(address)"];
  const withOwner = setup.owner !== undefined && setup.owner !== null ? [...signatures, "owner()"] : signatures;
  chain.setCode(address, code(withOwner));
  chain.returns(address, ERC20, "name", setup.name ?? "Plain Token", sel("name()"));
  chain.returns(address, ERC20, "symbol", setup.symbol ?? "PLAIN", sel("symbol()"));
  chain.returns(address, ERC20, "decimals", 18, sel("decimals()"));
  chain.returns(address, ERC20, "totalSupply", SUPPLY, sel("totalSupply()"));
  if (setup.owner) chain.returns(address, ERC20, "owner", setup.owner, sel("owner()"));
  const poolBalance = setup.poolBalance ?? SUPPLY / 5n;
  chain.on(address, sel("balanceOf(address)"), (data) => {
    const who = `0x${data.slice(-40)}`.toLowerCase();
    return encodeFunctionResult({ abi: ERC20, functionName: "balanceOf", result: who === POOL_MANAGER.toLowerCase() ? poolBalance : 0n });
  });
  if (setup.probe !== null) {
    const p = setup.probe ?? { sentOk: true, returnOk: true, received: 1n, returned: 1n };
    chain.on(POOL_MANAGER, sel("probe(address,address,uint256)"), (data, overridden) => {
      if (!overridden) throw new Error("probe must run with a state override");
      const amount = BigInt(`0x${data.slice(-64)}`);
      const received = p.received === 1n ? amount : p.received;
      const returned = p.returned === 1n ? received : p.returned;
      return encodeFunctionResult({ abi: probe.abi as Abi, functionName: "probe", result: [p.sentOk, p.returnOk, received, returned] } as never);
    });
  }
  return address;
}

function holdersLogs(entries: [Address, bigint][]): LogsSource {
  const logs: RawLog[] = entries.map(([to, value], i) => ({
    address: TOKEN,
    topics: [TRANSFER_TOPIC, pad(zeroAddress).toLowerCase() as Hex, pad(to).toLowerCase() as Hex],
    data: toHex(value, { size: 32 }),
    blockNumber: BigInt(i + 1),
    transactionHash: pad(toHex(i + 1), { size: 32 }),
    logIndex: 0,
  }));
  return { kind: "archive_rpc", getLogs: async () => ({ status: "ok", logs }) };
}

const spreadHolders = holdersLogs([
  [POOL_MANAGER, SUPPLY / 2n],
  ...Array.from({ length: 50 }, (_, i) => [addr(0x9000 + i), SUPPLY / 100n] as [Address, bigint]),
]);

const statusOf = (v: { checks: { id: string; status: string; code: string }[] }, id: string) => v.checks.find((c) => c.id === id);

describe("risk engine verdicts", () => {
  it("passes main assets by address with only the main_asset check", async () => {
    const chain = new FakeChain();
    const weth = token(chain, { address: ENGINE_CONFIG.weth, symbol: "WETH" });
    const v = await createRiskEngine({ client: chain.client() }).checkToken(weth);
    expect(v.verdict).toBe("PASS");
    expect(v.checks.map((c) => c.id)).toEqual(["code_present", "main_asset"]);
    expect(v.ruleVersion).toBe("2026.12.6");
    expect(v.origin).toBe("main_asset");
  });

  it("passes a stock token from the recorded list", async () => {
    const chain = new FakeChain();
    const nvda = token(chain, { address: "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC", symbol: "NVDA" });
    const v = await createRiskEngine({ client: chain.client() }).checkToken(nvda);
    expect(v.verdict).toBe("PASS");
    expect(statusOf(v, "main_asset")?.code).toBe("check_main_asset");
  });

  it("passes a clean token only when every mandatory check passes", async () => {
    const chain = new FakeChain();
    token(chain);
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
    expect(v.reasons).toEqual([]);
    expect(v.verdict).toBe("PASS");
    expect(statusOf(v, "honeypot")).toMatchObject({ status: "pass", code: "check_transfer_sim" });
    expect(statusOf(v, "holders")).toMatchObject({ status: "pass", code: "check_holders_ok" });
    expect(statusOf(v, "snipe_exemptions")).toMatchObject({ status: "skipped" });
    expect(statusOf(v, "template")).toMatchObject({ status: "skipped", code: "check_template_none" });
    expect(v.origin).toBe("manual");
  });

  it("fails closed when the holders source is unavailable", async () => {
    const chain = new FakeChain();
    token(chain);
    const v = await createRiskEngine({ client: chain.client() }).checkToken(TOKEN);
    expect(v.verdict).toBe("REJECT");
    expect(v.reasons).toEqual(["check_holders_unavailable"]);
  });

  it("rejects an address without code", async () => {
    const v = await createRiskEngine({ client: new FakeChain().client() }).checkToken(addr(0x1234));
    expect(v.verdict).toBe("REJECT");
    expect(v.reasons).toEqual(["check_no_code"]);
    expect(v.origin).toBe("unknown");
  });

  it("rejects a honeypot whose sell leg is blocked", async () => {
    const chain = new FakeChain();
    token(chain, { probe: { sentOk: true, returnOk: false, received: 1n, returned: 0n } });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
    expect(v.verdict).toBe("REJECT");
    expect(statusOf(v, "honeypot")).toMatchObject({ status: "fail", code: "check_transfer_blocked" });
  });

  it("rejects a transfer tax above the threshold", async () => {
    const chain = new FakeChain();
    const amount = SUPPLY / 10_000n;
    token(chain, { probe: { sentOk: true, returnOk: true, received: (amount * 85n) / 100n, returned: 1n } });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
    expect(statusOf(v, "honeypot")).toMatchObject({ status: "fail", code: "check_transfer_tax_high" });
    expect(v.checks.find((c) => c.id === "honeypot")?.params.buyTaxBps).toBe(1500);
  });

  it("adds what the pool keeps to the cost of a trade", async () => {
    const check = async (poolCost: () => Promise<{ buyBps: number; sellBps: number } | null>) => {
      const chain = new FakeChain();
      const amount = SUPPLY / 10_000n;
      token(chain, { probe: { sentOk: true, returnOk: true, received: amount, returned: amount } });
      return (await createRiskEngine({ client: chain.client(), logs: spreadHolders, poolCost }).checkToken(TOKEN)).checks.find((c) => c.id === "honeypot");
    };
    expect(await check(async () => ({ buyBps: 400, sellBps: 400 }))).toMatchObject({ status: "pass", params: { buyTaxBps: 0, buyCostBps: 400, sellCostBps: 400 } });
    expect(await check(async () => ({ buyBps: 400, sellBps: 2_500 }))).toMatchObject({ status: "fail", code: "check_transfer_tax_high", params: { sellCostBps: 2_500 } });
    expect(await check(async () => null)).toMatchObject({ status: "pass", params: { buyCostBps: 0 } });
    expect(await check(async () => Promise.reject(new Error("down")))).toMatchObject({ status: "unavailable", params: { reason: "pool_cost" } });
  });

  it("reports the simulation unavailable when no holder has a balance", async () => {
    const chain = new FakeChain();
    token(chain, { poolBalance: 0n });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
    expect(statusOf(v, "honeypot")).toMatchObject({ status: "unavailable", code: "check_transfer_sim_unavailable" });
    expect(v.verdict).toBe("REJECT");
  });

  it("rejects a mintable token with an active owner", async () => {
    const chain = new FakeChain();
    token(chain, { signatures: ["transfer(address,uint256)", "mint(address,uint256)", "setBlacklist(address,bool)"], owner: addr(0xabc) });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
    expect(v.reasons).toEqual(["check_owner_active", "check_selectors_dangerous"]);
    expect(v.checks.find((c) => c.id === "selectors")?.params.categories).toBe("mint, blacklist");
  });

  it("accepts dangerous functions once ownership is renounced", async () => {
    const chain = new FakeChain();
    token(chain, { signatures: ["transfer(address,uint256)", "setFee(uint256)"], owner: zeroAddress });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
    expect(statusOf(v, "owner")?.code).toBe("check_owner_renounced");
    expect(statusOf(v, "selectors")).toMatchObject({ status: "pass", code: "check_selectors_unreachable" });
  });

  it("rejects EIP-1967 proxies and delegatecall", async () => {
    const chain = new FakeChain();
    token(chain);
    chain.setStorage(TOKEN, SLOTS.eip1967Implementation, pad(addr(0xdead), { size: 32 }));
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
    expect(statusOf(v, "proxy")).toMatchObject({ status: "fail", code: "check_proxy_eip1967" });

    const other = new FakeChain();
    token(other);
    other.setCode(TOKEN, code(["transfer(address,uint256)"], "f4"));
    const w = await createRiskEngine({ client: other.client(), logs: spreadHolders }).checkToken(TOKEN);
    expect(statusOf(w, "proxy")).toMatchObject({ status: "fail", code: "check_delegatecall" });
  });

  it("rejects a clone of a stock ticker, including homoglyph tricks", async () => {
    for (const symbol of ["TSLA", "tsla", "TЅLA", "WETH"]) {
      const chain = new FakeChain();
      token(chain, { symbol });
      const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
      expect(statusOf(v, "clone_ticker")?.code, symbol).toBe("check_clone_ticker");
    }
  });

  it("rejects concentrated holdings", async () => {
    const chain = new FakeChain();
    token(chain);
    const logs = holdersLogs([[POOL_MANAGER, SUPPLY / 2n], [addr(0x9001), SUPPLY / 2n]]);
    const v = await createRiskEngine({ client: chain.client(), logs }).checkToken(TOKEN);
    expect(statusOf(v, "holders")).toMatchObject({ status: "fail", code: "check_holders_concentrated" });
    expect(v.verdict).toBe("REJECT");
    expect(v.origin).toBe("manual");
  });

  it("caches a verdict for at most 60 seconds", async () => {
    const chain = new FakeChain();
    token(chain);
    let clock = 1_000_000;
    const engine = createRiskEngine({ client: chain.client(), logs: spreadHolders, now: () => clock, cacheTtlMs: 600_000 });
    const first = await engine.checkToken(TOKEN);
    const requests = chain.requests;
    expect(await engine.checkToken(TOKEN)).toBe(first);
    expect(chain.requests).toBe(requests);
    expect(Date.parse(first.cachedUntil) - clock).toBe(60_000);
    clock += 60_001;
    await engine.checkToken(TOKEN);
    expect(chain.requests).toBeGreaterThan(requests);
  });
});

describe("risk engine: launch template fast path", () => {
  const fixture = (name: string): Hex => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim() as Hex;
  const LAUNCH: Address = getAddress("0x88620980ddd5c92d561cd0edfa145511f2aefe64");
  const CURVE: Address = getAddress("0x1f31b925f4c578a6e92a16d97a85a198698ea093");

  function launch(chain: FakeChain, curveTaxBps = 0): void {
    token(chain, { address: LAUNCH, symbol: "MEME", probe: null });
    chain.setCode(LAUNCH, fixture("venue1-v2-token.hex"));
    chain.setCode(CURVE, fixture("venue1-v2-curve.hex"));
    chain.returns(CURVE, ERC20, "token", LAUNCH, sel("token()"));
    chain.returns(LAUNCH, ERC20, "curve", CURVE, sel("curve()"));
    chain.returns(CURVE, ERC20, "graduated", false, sel("graduated()"));
    chain.returns(CURVE, ERC20, "feeBps", 100n, sel("feeBps()"));
    chain.returns(CURVE, ERC20, "creatorTaxBps", BigInt(curveTaxBps), sel("creatorTaxBps()"));
    chain.returns(CURVE, ERC20, "currentSnipeTaxBps", 0n, sel("currentSnipeTaxBps(address)"));
    chain.on(LAUNCH, sel("balanceOf(address)"), (data) => {
      const who = `0x${data.slice(-40)}`.toLowerCase();
      return encodeFunctionResult({ abi: ERC20, functionName: "balanceOf", result: who === CURVE.toLowerCase() ? (SUPPLY * 8n) / 10n : 0n });
    });
    chain.on(CURVE, sel("probe(address,address,uint256)"), (data) => {
      const amount = BigInt(`0x${data.slice(-64)}`);
      return encodeFunctionResult({ abi: probe.abi as Abi, functionName: "probe", result: [true, true, amount, amount] } as never);
    });
  }

  function sources(exempt: number): LogsSource {
    return {
      kind: "archive_rpc",
      async getLogs(filter) {
        if (filter.topics[0] === ENGINE_CONFIG.snipeExemptTopic) {
          return {
            status: "ok",
            logs: Array.from({ length: exempt }, (_, i) => ({
              address: CURVE,
              topics: [ENGINE_CONFIG.snipeExemptTopic, pad(addr(0x5000 + i)).toLowerCase() as Hex],
              data: "0x",
              blockNumber: 1n,
              transactionHash: pad("0x01", { size: 32 }),
              logIndex: i,
            })),
          };
        }
        return spreadHolders.getLogs(filter);
      },
    };
  }

  it("covers the contract checks with the template and still checks distribution", async () => {
    const chain = new FakeChain();
    launch(chain);
    const v = await createRiskEngine({ client: chain.client(), logs: sources(2) }).checkToken(LAUNCH);
    expect(statusOf(v, "template")).toMatchObject({ status: "pass", code: "check_template_match" });
    for (const id of ["proxy", "owner", "selectors"]) expect(statusOf(v, id)).toMatchObject({ status: "skipped", code: "check_covered_by_template" });
    expect(statusOf(v, "honeypot")).toMatchObject({ status: "pass" });
    expect(v.checks.find((c) => c.id === "honeypot")?.params).toMatchObject({ holder: "curve", curveFeeBps: 100, creatorTaxBps: 0 });
    expect(statusOf(v, "snipe_exemptions")).toMatchObject({ status: "pass", code: "check_snipe_exemptions_ok" });
    expect(v.verdict).toBe("PASS");
    expect(v.origin).toBe("launchpad");
  });

  it("warns, without rejecting, about many snipe-tax exempt wallets on a launch", async () => {
    const chain = new FakeChain();
    launch(chain);
    const v = await createRiskEngine({ client: chain.client(), logs: sources(20) }).checkToken(LAUNCH);
    expect(statusOf(v, "snipe_exemptions")).toMatchObject({ status: "warn", code: "check_snipe_exemptions_high" });
    expect(v.verdict).toBe("PASS");
    expect(v.reasons).toEqual([]);
  });

  it("reads snipe exemptions from the launch window of a listed token", async () => {
    const chain = new FakeChain();
    launch(chain);
    const seen: { fromBlock?: bigint; toBlock?: bigint }[] = [];
    const logs: LogsSource = {
      kind: "archive_rpc",
      async getLogs(filter) {
        if (filter.topics[0] === ENGINE_CONFIG.snipeExemptTopic) {
          seen.push({ fromBlock: filter.fromBlock, toBlock: filter.toBlock });
          return { status: "ok", logs: [] };
        }
        return spreadHolders.getLogs(filter);
      },
    };
    const v = await createRiskEngine({ client: chain.client(), logs, launchBlock: () => 40_138_679 }).checkToken(LAUNCH);
    expect(seen).toEqual([{ fromBlock: 40_138_679n, toBlock: 40_188_679n }]);
    expect(statusOf(v, "snipe_exemptions")).toMatchObject({ status: "pass", code: "check_snipe_exemptions_ok" });
    expect(v.checks.find((c) => c.id === "snipe_exemptions")?.params).toMatchObject({ exemptWallets: 0, exemptShareBps: 0 });
  });

  it("keeps an empty full-history exemption scan as not run", async () => {
    const chain = new FakeChain();
    launch(chain);
    const v = await createRiskEngine({ client: chain.client(), logs: sources(0) }).checkToken(LAUNCH);
    expect(statusOf(v, "snipe_exemptions")).toMatchObject({ status: "unavailable" });
  });

  it("still rejects a launch whose live creator tax is above the threshold", async () => {
    const chain = new FakeChain();
    launch(chain, 1000);
    const v = await createRiskEngine({ client: chain.client(), logs: sources(1) }).checkToken(LAUNCH);
    expect(statusOf(v, "honeypot")).toMatchObject({ status: "fail", code: "check_transfer_tax_high" });
    expect(v.verdict).toBe("REJECT");
    expect(v.reasons).toEqual(["check_transfer_tax_high"]);
  });

  it("runs a fresh scan only when the cached verdict is at least 10 s old", async () => {
    const chain = new FakeChain();
    launch(chain);
    let clock = 1_000_000;
    const engine = createRiskEngine({ client: chain.client(), now: () => clock });
    const first = await engine.checkToken(LAUNCH);
    clock += 5_000;
    expect((await engine.checkToken(LAUNCH, { fresh: true })).checkedAt).toBe(first.checkedAt);
    clock += 6_000;
    const fresh = await engine.checkToken(LAUNCH, { fresh: true });
    expect(fresh.checkedAt).toBe(new Date(clock).toISOString());
    expect((await engine.checkToken(LAUNCH)).checkedAt).toBe(fresh.checkedAt);
  });

  it("reports distribution sources unavailable on a launch without rejecting", async () => {
    const chain = new FakeChain();
    launch(chain);
    const v = await createRiskEngine({ client: chain.client() }).checkToken(LAUNCH);
    expect(statusOf(v, "snipe_exemptions")).toMatchObject({ status: "unavailable" });
    expect(statusOf(v, "holders")).toMatchObject({ status: "unavailable" });
    expect(v.verdict).toBe("PASS");
  });

  it("refuses the template when the curve does not point back", async () => {
    const chain = new FakeChain();
    launch(chain);
    chain.returns(CURVE, ERC20, "token", addr(0xbad), sel("token()"));
    const v = await createRiskEngine({ client: chain.client(), logs: sources(0) }).checkToken(LAUNCH);
    expect(statusOf(v, "template")).toMatchObject({ status: "fail", code: "check_template_mismatch" });
    expect(v.verdict).toBe("REJECT");
    expect(v.origin).toBe("manual");
  });

  it("passes the template of a token proven by its launch event even without a template match", async () => {
    const chain = new FakeChain();
    launch(chain);
    chain.returns(CURVE, ERC20, "token", addr(0xbad), sel("token()"));
    const v = await createRiskEngine({ client: chain.client(), logs: sources(0), launchpadOrigin: (a) => a === LAUNCH }).checkToken(LAUNCH);
    expect(v.origin).toBe("launchpad");
    expect(statusOf(v, "template")).toMatchObject({ status: "pass", code: "check_launch_factory" });
    expect(v.checks.find((c) => c.id === "template")?.params).toEqual({ template: "venue_1_v2_token" });
    expect(statusOf(v, "proxy")?.status).not.toBe("skipped");
    expect(v.verdict).toBe("PASS");
  });

  it("keeps contract findings advisory for a launch-event token with no template", async () => {
    const chain = new FakeChain();
    token(chain, { signatures: ["transfer(address,uint256)", "mint(address,uint256)"], owner: addr(0xabc) });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders, launchpadOrigin: () => true }).checkToken(TOKEN);
    expect(statusOf(v, "template")).toMatchObject({ status: "pass", code: "check_launch_factory" });
    expect(v.checks.find((c) => c.id === "template")?.params).toEqual({});
    expect(statusOf(v, "owner")).toMatchObject({ status: "warn", code: "check_owner_active" });
    expect(statusOf(v, "selectors")).toMatchObject({ status: "warn", code: "check_selectors_dangerous" });
    expect(v.origin).toBe("launchpad");
    expect(v.verdict).toBe("PASS");
  });

  it("keeps the full rules when the launch lookup fails", async () => {
    const chain = new FakeChain();
    launch(chain);
    chain.returns(CURVE, ERC20, "token", addr(0xbad), sel("token()"));
    const v = await createRiskEngine({ client: chain.client(), logs: sources(0), launchpadOrigin: () => { throw new Error("down"); } }).checkToken(LAUNCH);
    expect(v.origin).toBe("manual");
    expect(v.verdict).toBe("REJECT");
  });
});

describe("risk engine: instant launch template (venue 1 V3)", () => {
  const fixture = (name: string): Hex => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim() as Hex;
  const LAUNCH: Address = getAddress("0xA9C521f57a8b37700D61C2c2Ca07E1041Eca4b09");
  const FACTORY = ENGINE_CONFIG.templates.find((t) => t.id === "venue_1_v3_token")!.factory;
  const HOOK: Address = getAddress("0xb496109611aafb4f4b3792fff19f7bc80e5d65cc");
  const HOOK_OF = parseAbi(["function hookOf(address token) view returns (address)"]);
  const concentrated = holdersLogs([[POOL_MANAGER, SUPPLY / 2n], [addr(0x9001), SUPPLY / 2n]]);

  type LaunchRecord = "hook" | "zero" | "revert" | "rpc_down";

  function launch(chain: FakeChain, record: LaunchRecord, setup: TokenSetup = {}): void {
    token(chain, { address: LAUNCH, symbol: "TSLA", ...setup });
    chain.setCode(LAUNCH, fixture("venue1-v3-token.hex"));
    if (record === "revert") return;
    chain.on(FACTORY, sel("hookOf(address)"), (data) => {
      if (record === "rpc_down") throw new Error("upstream down");
      expect(`0x${data.slice(-40)}`.toLowerCase()).toBe(LAUNCH.toLowerCase());
      return encodeFunctionResult({ abi: HOOK_OF, functionName: "hookOf", result: record === "hook" ? HOOK : zeroAddress });
    });
  }

  it("passes a token the factory launched, with distribution findings as warnings", async () => {
    const chain = new FakeChain();
    launch(chain, "hook");
    const v = await createRiskEngine({ client: chain.client(), logs: concentrated }).checkToken(LAUNCH);
    expect(statusOf(v, "template")).toMatchObject({ status: "pass", code: "check_template_match" });
    expect(v.checks.find((c) => c.id === "template")?.params).toMatchObject({ template: "venue_1_v3_token", venue: "venue_1" });
    for (const id of ["proxy", "owner", "selectors"]) expect(statusOf(v, id)).toMatchObject({ status: "skipped", code: "check_covered_by_template" });
    expect(statusOf(v, "holders")).toMatchObject({ status: "warn", code: "check_holders_concentrated" });
    expect(statusOf(v, "clone_ticker")).toMatchObject({ status: "warn", code: "check_clone_ticker" });
    expect(v.origin).toBe("launchpad");
    expect(v.verdict).toBe("PASS");
    expect(v.reasons).toEqual([]);
  });

  it("refuses the template when the factory has no record of the token", async () => {
    for (const record of ["revert", "zero"] as const) {
      const chain = new FakeChain();
      launch(chain, record);
      const v = await createRiskEngine({ client: chain.client(), logs: concentrated }).checkToken(LAUNCH);
      expect(statusOf(v, "template"), record).toMatchObject({ status: "fail", code: "check_template_mismatch" });
      expect(statusOf(v, "proxy"), record).toMatchObject({ status: "fail", code: "check_delegatecall" });
      expect(statusOf(v, "holders"), record).toMatchObject({ status: "fail" });
      expect(v.origin, record).toBe("manual");
      expect(v.verdict, record).toBe("REJECT");
    }
  });

  it("fails closed when the launch record cannot be read", async () => {
    const chain = new FakeChain();
    launch(chain, "rpc_down");
    const v = await createRiskEngine({ client: chain.client(), logs: concentrated }).checkToken(LAUNCH);
    expect(statusOf(v, "template")).toMatchObject({ status: "unavailable", code: "check_template_unavailable" });
    expect(v.origin).toBe("manual");
    expect(v.verdict).toBe("REJECT");
  });

  it("still rejects a launched token whose transfers are blocked", async () => {
    const chain = new FakeChain();
    launch(chain, "hook", { probe: { sentOk: true, returnOk: false, received: 1n, returned: 0n } });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(LAUNCH);
    expect(statusOf(v, "honeypot")).toMatchObject({ status: "fail", code: "check_transfer_blocked" });
    expect(v.origin).toBe("launchpad");
    expect(v.verdict).toBe("REJECT");
    expect(v.reasons).toEqual(["check_transfer_blocked"]);
  });

  it("does not reject a launched token when the simulation cannot run", async () => {
    const chain = new FakeChain();
    launch(chain, "hook", { poolBalance: 0n });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(LAUNCH);
    expect(statusOf(v, "honeypot")).toMatchObject({ status: "unavailable", code: "check_transfer_sim_unavailable" });
    expect(v.verdict).toBe("PASS");
  });
});

describe("risk engine: recorded launch templates of every factory", () => {
  const fixture = (name: string): Hex => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim() as Hex;
  const PROOFS = parseAbi([
    "function launchFactory() view returns (address)",
    "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  ]);
  const byId = (id: string) => ENGINE_CONFIG.templates.find((t) => t.id === id)!;

  it("passes a V1 token whose launchFactory() is its template's factory", async () => {
    const late = byId("venue_1_v1_late_token");
    for (const [answer, expected] of [
      ["factory", { status: "pass", code: "check_template_match" }],
      ["other", { status: "fail", code: "check_template_mismatch" }],
      ["revert", { status: "fail", code: "check_template_mismatch" }],
      ["down", { status: "unavailable", code: "check_template_unavailable" }],
    ] as const) {
      const chain = new FakeChain();
      token(chain, { symbol: "LATE" });
      chain.setCode(TOKEN, fixture("venue1-v1-late-token.hex"));
      if (answer !== "revert") {
        chain.on(TOKEN, sel("launchFactory()"), () => {
          if (answer === "down") throw new Error("upstream down");
          return encodeFunctionResult({ abi: PROOFS, functionName: "launchFactory", result: answer === "factory" ? late.factory : addr(0xbad) });
        });
      }
      const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
      expect(statusOf(v, "template"), answer).toMatchObject(expected);
      expect(v.origin, answer).toBe(answer === "factory" ? "launchpad" : "manual");
    }
  });

  it("passes a direct V2 token only when its factory-hooked pool exists", async () => {
    const direct = byId("venue_1_v2_direct_token");
    const id = keccak256(
      encodeAbiParameters(
        [{ type: "tuple", components: [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }] }],
        [[zeroAddress, TOKEN, 10_000, 200, direct.factory]],
      ),
    );
    for (const price of [79228162514264337593543950336n, 0n]) {
      const chain = new FakeChain();
      token(chain, { symbol: "DIRECT" });
      chain.setCode(TOKEN, fixture("venue1-v2-direct-token.hex"));
      chain.on(ENGINE_CONFIG.stateView, sel("getSlot0(bytes32)"), (data) => {
        expect(`0x${data.slice(10)}`).toBe(id);
        return encodeFunctionResult({ abi: PROOFS, functionName: "getSlot0", result: [price, 0, 0, 0] });
      });
      const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders }).checkToken(TOKEN);
      expect(statusOf(v, "template")).toMatchObject(price > 0n ? { status: "pass", code: "check_template_match" } : { status: "fail", code: "check_template_mismatch" });
    }
  });
});

describe("risk engine: holder sources", () => {
  const SENDER = addr(0xf00d);
  const split: HolderBalance[] = [
    { address: POOL_MANAGER, balance: (SUPPLY * 64n) / 100n, isContract: true },
    ...Array.from({ length: 12 }, (_, i) => ({ address: addr(0x9100 + i), balance: (SUPPLY * 3n) / 100n, isContract: false })),
  ];

  it("uses the host index first and merges wallets funded by one sender", async () => {
    const chain = new FakeChain();
    token(chain);
    const firstIn = new Map(split.slice(1).map((h, i) => [h.address, { tx: pad(toHex(i + 1), { size: 32 }), from: SENDER }] as const));
    const holders = async () => ({ status: "ready" as const, snapshot: { holders: split, firstIn, source: "chain_index" } });
    const v = await createRiskEngine({ client: chain.client(), logs: spreadHolders, holders }).checkToken(TOKEN);
    expect(statusOf(v, "holders")).toMatchObject({ status: "fail", code: "check_holders_concentrated" });
    expect(v.checks.find((c) => c.id === "holders")?.params).toMatchObject({ top10Bps: 3600, source: "chain_index", clustered: true, holders: 12 });
  });

  it("falls back to the archive logs while the index is still reading, and says so when nothing answers", async () => {
    const chain = new FakeChain();
    token(chain);
    const holders = async () => ({ status: "indexing" as const, progress: 42 });
    const fallback = await createRiskEngine({ client: chain.client(), logs: spreadHolders, holders }).checkToken(TOKEN);
    expect(statusOf(fallback, "holders")).toMatchObject({ status: "pass", code: "check_holders_ok" });
    const none = await createRiskEngine({ client: chain.client(), holders }).checkToken(TOKEN);
    expect(statusOf(none, "holders")).toMatchObject({ status: "unavailable", code: "check_holders_indexing" });
    expect(none.checks.find((c) => c.id === "holders")?.params).toEqual({ progress: 42 });
    expect(none.reasons).toEqual(["check_holders_indexing"]);
  });

  it("pages the explorer holder list until ten holders remain after exclusions", async () => {
    const chain = new FakeChain();
    token(chain);
    const urls: string[] = [];
    const page = (items: [Address, bigint][], next: Record<string, string | number> | null) =>
      new Response(JSON.stringify({ items: items.map(([hash, value]) => ({ address: { hash }, value: value.toString() })), next_page_params: next }), { status: 200 });
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const url = String(input);
      urls.push(url);
      if (!url.includes("/holders")) return new Response(JSON.stringify({ holders_count: "1234" }), { status: 200 });
      if (!url.includes("items_count")) return page([[POOL_MANAGER, SUPPLY / 2n], ...Array.from({ length: 4 }, (_, i) => [addr(0x9200 + i), SUPPLY / 50n] as [Address, bigint])], { items_count: 5, value: "1" });
      return page(Array.from({ length: 20 }, (_, i) => [addr(0x9300 + i), SUPPLY / 100n] as [Address, bigint]), null);
    });
    try {
      const v = await createRiskEngine({ client: chain.client(), explorerApiUrl: "https://explorer.test", explorerApiKey: "k" }).checkToken(TOKEN);
      expect(statusOf(v, "holders")).toMatchObject({ status: "pass", code: "check_holders_ok" });
      expect(v.checks.find((c) => c.id === "holders")?.params).toMatchObject({ top10Bps: 1400, holders: 1234, source: "explorer_holders", clustered: false });
      expect(urls.filter((u) => u.includes("/holders"))).toHaveLength(2);
      expect(urls.every((u) => u.includes("apikey=k"))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
