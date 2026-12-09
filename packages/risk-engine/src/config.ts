import { getAddress, type Address, type Hex } from "viem";
import contracts from "../../../config/contracts/4663.json" with { type: "json" };
import stockTokens from "../../../config/contracts/4663-stock-tokens.json" with { type: "json" };
import type { CodeTemplate } from "./bytecode";

export const RULE_VERSION = "2026.12.5";

export interface MainAsset {
  address: Address;
  symbol: string;
  decimals: number;
  kind: "wrapped_native" | "stable" | "stock";
}

/**
 * The on-chain proof a template match also needs: `code` the match alone, `launch_factory` the
 * creator words agree and launchFactory() returns the factory, `curve` the creator words agree and
 * the curve word holds a matching curve whose token() is the token, `hook` the creator words agree
 * and the factory's hookOf(token) returns a hook, `pool` the factory-hooked pool of the token exists.
 */
export type TemplateProof = "code" | "launch_factory" | "curve" | "hook" | "pool";

export interface PoolProof {
  fee: number;
  tickSpacing: number;
}

export interface LaunchTemplate extends CodeTemplate {
  id: string;
  venue: string;
  factory: Address;
  verify: TemplateProof;
  /** Immutable offsets that hold the creator; all must hold the same address. */
  creatorOffsets: readonly number[];
  /** Immutable offset that holds the curve, for `curve` proofs. */
  curveOffset: number | null;
  /** Curve code templates, for `curve` proofs; a curve must match one of them. */
  companions: readonly CodeTemplate[];
  /** Pool key settings, for `pool` proofs: native ETH, the token, these settings and the factory as hook. */
  pool: PoolProof | null;
}

export interface EngineConfig {
  chainId: number;
  mainAssets: ReadonlyMap<Address, MainAsset>;
  mainSymbols: ReadonlyMap<string, Address | "native">;
  templates: readonly LaunchTemplate[];
  protocolHolders: ReadonlySet<Address>;
  poolManager: Address;
  concentratedFactory: Address;
  pairFactory: Address;
  weth: Address;
  usdg: Address;
  stateView: Address;
  launchFactoryV2: Address;
  snipeExemptTopic: Hex;
}

interface RawCode {
  codeLength: number;
  immutableOffsets: number[];
  maskedKeccak: string;
}

interface RawTemplate extends RawCode {
  id: string;
  venue: string;
  factory: string;
  verify: string;
  creatorOffsets?: number[];
  curveOffset?: number;
  companions?: RawCode[];
  pool?: { fee: number; tickSpacing: number };
}

const PROOFS: readonly TemplateProof[] = ["code", "launch_factory", "curve", "hook", "pool"];

function code(raw: RawCode): CodeTemplate {
  return { codeLength: raw.codeLength, immutableOffsets: raw.immutableOffsets, maskedKeccak: raw.maskedKeccak as Hex };
}

function template(t: RawTemplate): LaunchTemplate {
  const verify = PROOFS.find((p) => p === t.verify);
  if (!verify) throw new Error(`launch template ${t.id} has no known proof`);
  const creatorOffsets = t.creatorOffsets ?? [];
  const companions = (t.companions ?? []).map(code);
  const offsetsKnown = creatorOffsets.every((o) => t.immutableOffsets.includes(o)) && (t.curveOffset === undefined || t.immutableOffsets.includes(t.curveOffset));
  const complete =
    (verify !== "curve" || (t.curveOffset !== undefined && companions.length > 0 && creatorOffsets.length > 0)) &&
    (verify !== "launch_factory" || creatorOffsets.length > 0) &&
    (verify !== "hook" || creatorOffsets.length > 0) &&
    (verify !== "pool" || t.pool !== undefined);
  if (!offsetsKnown || !complete) throw new Error(`launch template ${t.id} is incomplete`);
  return {
    id: t.id,
    venue: t.venue,
    factory: getAddress(t.factory),
    ...code(t),
    verify,
    creatorOffsets,
    curveOffset: t.curveOffset ?? null,
    companions,
    pool: t.pool ? { fee: t.pool.fee, tickSpacing: t.pool.tickSpacing } : null,
  };
}

function build(): EngineConfig {
  const weth = getAddress(contracts.mainAssets.weth.address);
  const usdg = getAddress(contracts.mainAssets.usdg.address);
  const assets = new Map<Address, MainAsset>();
  assets.set(weth, { address: weth, symbol: "WETH", decimals: 18, kind: "wrapped_native" });
  assets.set(usdg, { address: usdg, symbol: "USDG", decimals: 6, kind: "stable" });
  for (const t of stockTokens.tokens) {
    const address = getAddress(t.address);
    assets.set(address, { address, symbol: t.symbol, decimals: t.decimals, kind: "stock" });
  }
  const symbols = new Map<string, Address | "native">([["ETH", "native"]]);
  for (const a of assets.values()) symbols.set(a.symbol.toUpperCase(), a.address);

  const templates = (contracts.launchTemplates.templates as RawTemplate[]).map(template);

  return {
    chainId: contracts.chainId,
    mainAssets: assets,
    mainSymbols: symbols,
    templates,
    protocolHolders: new Set(contracts.protocolHolders.addresses.map((a) => getAddress(a))),
    poolManager: getAddress(contracts.venues.venue_3.poolManager.address),
    concentratedFactory: getAddress(contracts.venues.venue_3.concentratedFactory.address),
    pairFactory: getAddress(contracts.venues.venue_3.pairFactory.address),
    weth,
    usdg,
    stateView: getAddress(contracts.venues.venue_3.stateView.address),
    launchFactoryV2: getAddress(contracts.venues.venue_1.factoryV2.address),
    snipeExemptTopic: contracts.venues.venue_1.events.snipeTaxExempt.topic0 as Hex,
  };
}

export const ENGINE_CONFIG: EngineConfig = build();
