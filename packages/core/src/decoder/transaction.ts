import { decodeAbiParameters, decodeFunctionData, getAddress, isAddress, isHex, slice, type Address, type Hex } from "viem";
import { BATCH_ABI, PERMIT2_ABI, SELECTORS, TOKEN_ABI } from "./abis";
import { formatAmount, type BatchVia, type DecodedCall, type Intent } from "./types";

export interface TransactionPayload {
  to?: string | null;
  data?: string | null;
  value?: string | number | null;
}

/** Nested batches beyond this depth are refused rather than decoded. */
export const MAX_BATCH_DEPTH = 3;

const EXECUTION_TUPLE = [
  {
    type: "tuple[]",
    components: [
      { name: "target", type: "address" },
      { name: "value", type: "uint256" },
      { name: "callData", type: "bytes" },
    ],
  },
] as const;

const BATCH_SELECTORS: ReadonlySet<string> = new Set([
  SELECTORS.multicall,
  SELECTORS.multicallDeadline,
  SELECTORS.aggregate,
  SELECTORS.tryAggregate,
  SELECTORS.aggregate3,
  SELECTORS.aggregate3Value,
  SELECTORS.execute7579,
  SELECTORS.executeAccount,
  SELECTORS.executeBatchTuple,
  SELECTORS.executeBatchArrays,
]);

const CALLTYPE_SINGLE = 0x00;
const CALLTYPE_BATCH = 0x01;
const CALLTYPE_DELEGATECALL = 0xff;

export class DecodeError extends Error {
  override readonly name = "DecodeError";
}

function parseValue(value: TransactionPayload["value"]): bigint {
  if (value === undefined || value === null || value === "") return 0n;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new DecodeError("value");
    return BigInt(value);
  }
  if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) throw new DecodeError("value");
  return BigInt(value);
}

function parseTo(to: TransactionPayload["to"]): Address | null {
  if (to === undefined || to === null || to === "") return null;
  if (!isAddress(to, { strict: false })) throw new DecodeError("to");
  return getAddress(to);
}

function parseData(data: TransactionPayload["data"]): Hex {
  if (data === undefined || data === null || data === "" || data === "0x") return "0x";
  if (!isHex(data) || data.length % 2 !== 0) throw new DecodeError("data");
  return data.toLowerCase() as Hex;
}

function decodeTokenCall(to: Address, data: Hex): Intent | null {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: TOKEN_ABI, data });
  } catch {
    return null;
  }
  const selector = slice(data, 0, 4);
  switch (decoded.functionName) {
    case "approve": {
      const [spender, amount] = decoded.args;
      return { type: "erc20_approve", token: to, spender: getAddress(spender), amount: formatAmount(amount) };
    }
    case "increaseAllowance": {
      const [spender, amount] = decoded.args;
      return { type: "erc20_increase_allowance", token: to, spender: getAddress(spender), amount: formatAmount(amount) };
    }
    case "transfer": {
      const [recipient, amount] = decoded.args;
      return { type: "erc20_transfer", token: to, to: getAddress(recipient), amount: formatAmount(amount) };
    }
    case "transferFrom": {
      const [from, recipient, amountOrId] = decoded.args;
      return { type: "transfer_from", token: to, from: getAddress(from), to: getAddress(recipient), amountOrId: amountOrId.toString() };
    }
    case "setApprovalForAll": {
      const [operator, approved] = decoded.args;
      return { type: "nft_set_approval_for_all", token: to, operator: getAddress(operator), approved };
    }
    case "safeTransferFrom": {
      if (selector === SELECTORS.safeTransferFrom1155) {
        const [from, recipient, id, amount] = decoded.args as readonly [Address, Address, bigint, bigint, Hex];
        return { type: "nft_safe_transfer_from", token: to, from: getAddress(from), to: getAddress(recipient), tokenId: id.toString(), amount: amount.toString() };
      }
      const [from, recipient, tokenId] = decoded.args as readonly [Address, Address, bigint];
      return { type: "nft_safe_transfer_from", token: to, from: getAddress(from), to: getAddress(recipient), tokenId: tokenId.toString(), amount: null };
    }
    case "safeBatchTransferFrom": {
      const [from, recipient, ids, amounts] = decoded.args;
      return {
        type: "nft_safe_transfer_from",
        token: to,
        from: getAddress(from),
        to: getAddress(recipient),
        tokenId: ids.map((i) => i.toString()).join(","),
        amount: amounts.map((a) => a.toString()).join(","),
      };
    }
  }
}

function decodePermit2Call(to: Address, data: Hex): Intent | null {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: PERMIT2_ABI, data });
  } catch {
    return null;
  }
  if (decoded.functionName === "approve") {
    const [token, spender, amount, expiration] = decoded.args;
    return {
      type: "allowance_approve",
      allowanceContract: to,
      token: getAddress(token),
      spender: getAddress(spender),
      amount: amount === 2n ** 160n - 1n ? "unlimited" : formatAmount(amount),
      expiration: Number(expiration),
    };
  }
  const [approvals] = decoded.args;
  return {
    type: "allowance_lockdown",
    allowanceContract: to,
    pairs: approvals.map((p) => ({ token: getAddress(p.token), spender: getAddress(p.spender) })),
  };
}

interface RawCall {
  to: Address | null;
  value: bigint;
  data: Hex;
}

function batch(via: BatchVia, container: Address | null, calls: RawCall[], depth: number): Intent {
  return {
    type: "batch",
    via,
    container,
    calls: calls.map((c) => decodeCall(c.to, c.data, c.value, depth + 1)),
  };
}

function decode7579(container: Address, mode: Hex, executionCalldata: Hex, depth: number): Intent {
  const callType = Number.parseInt(mode.slice(2, 4), 16);
  if (callType === CALLTYPE_SINGLE) {
    if ((executionCalldata.length - 2) / 2 < 52) throw new DecodeError("erc7579_single");
    const target = getAddress(slice(executionCalldata, 0, 20));
    const value = BigInt(slice(executionCalldata, 20, 52));
    const callData = (executionCalldata.length - 2) / 2 > 52 ? slice(executionCalldata, 52) : "0x";
    return batch("erc7579_single", container, [{ to: target, value, data: callData }], depth);
  }
  if (callType === CALLTYPE_BATCH) {
    const [executions] = decodeAbiParameters(EXECUTION_TUPLE, executionCalldata);
    return batch(
      "erc7579_batch",
      container,
      executions.map((e) => ({ to: getAddress(e.target), value: e.value, data: e.callData })),
      depth,
    );
  }
  if (callType === CALLTYPE_DELEGATECALL) {
    if ((executionCalldata.length - 2) / 2 < 20) throw new DecodeError("erc7579_delegatecall");
    return { type: "delegatecall", container, target: getAddress(slice(executionCalldata, 0, 20)) };
  }
  throw new DecodeError("erc7579_calltype");
}

function decodeBatchCall(to: Address, data: Hex, depth: number): Intent | null {
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: BATCH_ABI, data });
  } catch {
    return null;
  }
  const selector = slice(data, 0, 4);
  switch (decoded.functionName) {
    case "multicall": {
      if (selector === SELECTORS.multicallDeadline) {
        const [, inner] = decoded.args as readonly [bigint, readonly Hex[]];
        return batch("multicall_deadline", to, inner.map((d) => ({ to, value: 0n, data: d })), depth);
      }
      const [inner] = decoded.args as readonly [readonly Hex[]];
      return batch("multicall", to, inner.map((d) => ({ to, value: 0n, data: d })), depth);
    }
    case "aggregate": {
      const [calls] = decoded.args;
      return batch("aggregate", to, calls.map((c) => ({ to: getAddress(c.target), value: 0n, data: c.callData })), depth);
    }
    case "tryAggregate": {
      const [, calls] = decoded.args;
      return batch("try_aggregate", to, calls.map((c) => ({ to: getAddress(c.target), value: 0n, data: c.callData })), depth);
    }
    case "aggregate3": {
      const [calls] = decoded.args;
      return batch("aggregate3", to, calls.map((c) => ({ to: getAddress(c.target), value: 0n, data: c.callData })), depth);
    }
    case "aggregate3Value": {
      const [calls] = decoded.args;
      return batch("aggregate3_value", to, calls.map((c) => ({ to: getAddress(c.target), value: c.value, data: c.callData })), depth);
    }
    case "execute": {
      if (selector === SELECTORS.execute7579) {
        const [mode, executionCalldata] = decoded.args as readonly [Hex, Hex];
        return decode7579(to, mode, executionCalldata, depth);
      }
      const [dest, value, func] = decoded.args as readonly [Address, bigint, Hex];
      return batch("account_execute", to, [{ to: getAddress(dest), value, data: func }], depth);
    }
    case "executeBatch": {
      if (selector === SELECTORS.executeBatchTuple) {
        const [calls] = decoded.args as readonly [readonly { target: Address; value: bigint; data: Hex }[]];
        return batch("account_execute_batch", to, calls.map((c) => ({ to: getAddress(c.target), value: c.value, data: c.data })), depth);
      }
      const [dests, values, funcs] = decoded.args as readonly [readonly Address[], readonly bigint[], readonly Hex[]];
      if (funcs.length !== dests.length || (values.length !== 0 && values.length !== dests.length)) {
        throw new DecodeError("execute_batch_lengths");
      }
      return batch(
        "account_execute_batch",
        to,
        dests.map((d, i) => ({ to: getAddress(d), value: values[i] ?? 0n, data: funcs[i] ?? "0x" })),
        depth,
      );
    }
  }
}

function decodeIntent(to: Address | null, data: Hex, value: bigint, depth: number): Intent {
  if (to === null) return { type: "contract_deploy", value: value.toString() };
  if (data === "0x") return { type: "native_transfer", to, value: value.toString() };
  if ((data.length - 2) / 2 < 4) return { type: "contract_call", to, selector: null, value: value.toString() };

  const selector = slice(data, 0, 4);
  if (selector === SELECTORS.permit2Approve || selector === SELECTORS.permit2Lockdown) {
    const permit2 = decodePermit2Call(to, data);
    if (permit2) return permit2;
  }
  const token = decodeTokenCall(to, data);
  if (token) return token;
  if (BATCH_SELECTORS.has(selector) && depth >= MAX_BATCH_DEPTH) return { type: "malformed", reason: "batch_too_deep" };
  const nested = decodeBatchCall(to, data, depth);
  if (nested) return nested;
  return { type: "contract_call", to, selector, value: value.toString() };
}

export function decodeCall(to: Address | null, data: Hex, value: bigint, depth = 0): DecodedCall {
  try {
    return { to, value: value.toString(), intent: decodeIntent(to, data, value, depth) };
  } catch (error) {
    const reason = error instanceof DecodeError ? error.message : "abi";
    return { to, value: value.toString(), intent: { type: "malformed", reason } };
  }
}

/** Decodes an `eth_sendTransaction` payload into a typed intent. Never throws. */
export function decodeTransaction(payload: TransactionPayload): DecodedCall {
  let to: Address | null;
  let data: Hex;
  let value: bigint;
  try {
    to = parseTo(payload.to);
    data = parseData(payload.data);
    value = parseValue(payload.value);
  } catch (error) {
    const reason = error instanceof DecodeError ? error.message : "payload";
    return { to: null, value: "0", intent: { type: "malformed", reason } };
  }
  return decodeCall(to, data, value);
}
