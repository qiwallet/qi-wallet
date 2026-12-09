import { getAddress, type Address } from "viem";
import { errorKind, noopLogger, type Logger } from "@qi/core";
import { readApprovals } from "./approvals";
import { readPoisoning } from "./poisoning";
import { buildFindings, scoresOf } from "./scores";
import type { AccountType, ChainReport, DelegateInfo, RadarChain, RadarReport } from "./types";

export interface RadarOptions {
  chains: readonly RadarChain[];
  logger?: Logger;
  now?: () => number;
  /** Per-chain budget; the whole check finishes within it because chains run in parallel. */
  chainTimeoutMs?: number;
}

export interface Radar {
  check(address: Address): Promise<RadarReport>;
}

const DELEGATION_PREFIX = "0xef0100";

class Timeout extends Error {
  override readonly name = "Timeout";
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Timeout("timeout")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error("rejected"));
      },
    );
  });
}

function accountOf(code: string | undefined, setup: RadarChain): { accountType: AccountType; delegate: DelegateInfo | null } {
  if (code === undefined || code === "0x") return { accountType: "eoa", delegate: null };
  const lower = code.toLowerCase();
  if (lower.startsWith(DELEGATION_PREFIX) && lower.length === 2 + 46) {
    const address = getAddress(`0x${lower.slice(8)}`);
    const known = setup.chain.knownDelegates.find((d) => d.address === address);
    return { accountType: "delegated", delegate: { address, known: known !== undefined, label: known?.label ?? null } };
  }
  return { accountType: "contract", delegate: null };
}

function unavailableChain(setup: RadarChain): ChainReport {
  return {
    chainId: setup.chain.chainId,
    name: setup.chain.name,
    ok: false,
    nonce: null,
    publicKeyExposed: null,
    accountType: null,
    delegate: null,
    approvals: { status: "unavailable", items: [] },
    poisoning: { status: "unavailable", suspects: [] },
  };
}

/** Address exposure check across the configured chains. Partial results are returned and marked. */
export function createRadar(options: RadarOptions): Radar {
  const logger = options.logger ?? noopLogger;
  const now = options.now ?? Date.now;
  const budget = options.chainTimeoutMs ?? 4000;

  async function checkChain(setup: RadarChain, address: Address, started: number): Promise<ChainReport> {
    const [nonce, code] = await Promise.all([
      setup.client.getTransactionCount({ address, blockTag: "latest" }),
      setup.client.getCode({ address, blockTag: "latest" }),
    ]);
    const account = accountOf(code, setup);
    const report: ChainReport = {
      chainId: setup.chain.chainId,
      name: setup.chain.name,
      ok: true,
      nonce,
      publicKeyExposed: account.accountType !== "contract" && nonce > 0,
      accountType: account.accountType,
      delegate: account.delegate,
      approvals: { status: "unavailable", items: [] },
      poisoning: { status: "unavailable", suspects: [] },
    };
    if (!setup.logs) return report;

    const remaining = Math.max(500, budget - (now() - started) - 200);
    const signal = AbortSignal.timeout(remaining);
    const [approvals, poisoning] = await Promise.allSettled([
      readApprovals(setup.client, setup.chain, setup.logs, address, Math.floor(now() / 1000), signal, remaining),
      readPoisoning(setup.logs, address, signal, remaining),
    ]);
    if (approvals.status === "fulfilled") report.approvals = approvals.value;
    else logger.warn({ event: "radar_approvals_unavailable", chainId: setup.chain.chainId, kind: errorKind(approvals.reason) });
    if (poisoning.status === "fulfilled") report.poisoning = poisoning.value;
    else logger.warn({ event: "radar_poisoning_unavailable", chainId: setup.chain.chainId, kind: errorKind(poisoning.reason) });
    return report;
  }

  return {
    async check(input: Address): Promise<RadarReport> {
      const address = getAddress(input);
      const started = now();
      const chains = await Promise.all(
        options.chains.map(async (setup) => {
          try {
            return await withTimeout(checkChain(setup, address, started), budget);
          } catch (error) {
            logger.warn({ event: "radar_chain_unavailable", chainId: setup.chain.chainId, kind: errorKind(error) });
            return unavailableChain(setup);
          }
        }),
      );
      const partial = chains.some((c) => !c.ok || c.approvals.status !== "ok" || c.poisoning.status !== "ok");
      return {
        address,
        checkedAt: new Date(started).toISOString(),
        partial,
        scores: scoresOf(chains),
        chains,
        findings: buildFindings(chains),
      };
    },
  };
}
