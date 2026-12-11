import { getAddress, hexToBytes, isAddress, isHex, type Address, type Hex, type TypedDataDefinition } from "viem";
import type { Signer } from "./account";
import { ERR, ProviderRpcError } from "./errors";

export type RequestArgs = { method: string; params?: unknown };

/** Request kinds, named as in the @qi/core firewall so a platform can pass a review straight to it. */
export type ReviewKind = "transaction" | "personalSign" | "typedData";

export interface Review {
  origin: string;
  chainId: number;
  from: Address;
  kind: ReviewKind;
  /**
   * transaction: the filled request in RPC shape (hex quantities, fees and nonce included).
   * personalSign: the message as the dApp sent it. typedData: the parsed EIP-712 object.
   */
  payload: unknown;
  /** personalSign only: the decoded text. */
  text?: string;
}

export interface ProviderDeps {
  /** Chains this provider serves. Anything else is refused with 4901. */
  chains: readonly number[];
  chainId(): number;
  switchChain(chainId: number): Promise<void> | void;
  /** Accounts the origin may see: empty while locked or not connected. */
  accounts(origin: string): Address[];
  /** Asks the user to connect the origin. Resolves with the accounts, or throws a 4001 ProviderRpcError. */
  connect(origin: string): Promise<Address[]>;
  disconnect(origin: string): Promise<void> | void;
  /** Unlocked signer for the address, or null while locked. */
  signer(address: Address): Signer | null;
  rpc(chainId: number, method: string, params: unknown[]): Promise<unknown>;
  /**
   * Shows the request to the user. Resolves when the user approves; throws a 4001 ProviderRpcError
   * otherwise. The platform runs Quantum Shield here and never resolves a blocked request while
   * Shield is on.
   */
  review(review: Review): Promise<void>;
}

/** Read methods forwarded to the RPC endpoint unchanged. */
export const READ_METHODS: ReadonlySet<string> = new Set([
  "eth_blockNumber",
  "eth_call",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_getStorageAt",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_maxPriorityFeePerGas",
]);

/** Methods refused on purpose: blind signatures, EIP-7702 authorizations, raw or batched sends. */
export const REFUSED_METHODS: ReadonlySet<string> = new Set([
  "eth_sign",
  "eth_signTransaction",
  "eth_sendRawTransaction",
  "eth_signTypedData",
  "eth_signTypedData_v1",
  "eth_signTypedData_v3",
  "eth_signAuthorization",
  "wallet_signAuthorization",
  "wallet_sendCalls",
  "eth_decrypt",
  "eth_getEncryptionPublicKey",
]);

/** Gas estimate headroom, in percent. */
const GAS_HEADROOM = 120n;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const qty = (v: bigint | number): Hex => `0x${BigInt(v).toString(16)}`;

function parseQty(v: unknown, field: string): bigint {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v)) return BigInt(v);
  if (typeof v === "string" && /^[0-9]+$/.test(v)) return BigInt(v);
  throw new ProviderRpcError(ERR.invalidParams, `Invalid ${field}`);
}

function parseChainId(v: unknown): number {
  const id = parseQty(v, "chainId");
  if (id > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProviderRpcError(ERR.invalidParams, "Invalid chainId");
  return Number(id);
}

function paramsOf(args: RequestArgs): unknown[] {
  if (args.params === undefined) return [];
  return Array.isArray(args.params) ? args.params : [args.params];
}

/** Message text when the bytes are readable UTF-8 without control characters, otherwise null. */
export function readableText(message: string): string | null {
  let text: string;
  if (isHex(message, { strict: true }) && message.length % 2 === 0) {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(hexToBytes(message));
    } catch {
      return null;
    }
  } else {
    text = message;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) return null;
  return text.trim().length > 0 ? text : null;
}

function permission(origin: string, accounts: Address[]): unknown[] {
  if (accounts.length === 0) return [];
  return [{ invoker: origin, parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: accounts }] }];
}

/**
 * The EIP-1193 request handler shared by the web app and the extension. The platform supplies
 * storage, the RPC transport and the review screen; the handler owns method routing, refusals,
 * parameter checks, transaction filling and signing.
 */
export function createProvider(deps: ProviderDeps): (origin: string, args: RequestArgs) => Promise<unknown> {
  const authorised = (origin: string, from: unknown): Address => {
    if (typeof from !== "string" || !isAddress(from, { strict: false })) throw new ProviderRpcError(ERR.invalidParams, "Invalid from address");
    const address = getAddress(from);
    if (!deps.accounts(origin).includes(address)) throw new ProviderRpcError(ERR.unauthorized, "This site is not connected to that account");
    return address;
  };

  const signerOf = (address: Address): Signer => {
    const s = deps.signer(address);
    if (!s) throw new ProviderRpcError(ERR.unauthorized, "Qi Wallet is locked");
    return s;
  };

  const requireChain = (id: number): void => {
    if (!deps.chains.includes(id)) throw new ProviderRpcError(ERR.chainDisconnected, `Chain ${id} is not supported by Qi Wallet`);
  };

  async function fees(chainId: number): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
    const block = (await deps.rpc(chainId, "eth_getBlockByNumber", ["latest", false])) as { baseFeePerGas?: string } | null;
    if (!block?.baseFeePerGas) throw new ProviderRpcError(ERR.internal, "The network did not report a base fee");
    const base = parseQty(block.baseFeePerGas, "baseFeePerGas");
    let priority = 0n;
    try {
      priority = parseQty(await deps.rpc(chainId, "eth_maxPriorityFeePerGas", []), "maxPriorityFeePerGas");
    } catch {
      priority = 0n;
    }
    return { maxFeePerGas: base * 2n + priority, maxPriorityFeePerGas: priority };
  }

  async function sendTransaction(origin: string, raw: unknown): Promise<Hex> {
    if (!isObj(raw)) throw new ProviderRpcError(ERR.invalidParams, "Invalid transaction");
    if (raw.authorizationList !== undefined || raw.type === "0x4" || raw.type === 4) {
      throw new ProviderRpcError(ERR.unauthorized, "EIP-7702 authorizations are refused by Qi Wallet");
    }
    const from = authorised(origin, raw.from);
    const chainId = deps.chainId();
    if (raw.chainId !== undefined && parseChainId(raw.chainId) !== chainId) throw new ProviderRpcError(ERR.chainDisconnected, "Transaction chain does not match the active chain");
    let to: Address | undefined;
    if (raw.to !== undefined && raw.to !== null) {
      if (typeof raw.to !== "string" || !isAddress(raw.to, { strict: false })) throw new ProviderRpcError(ERR.invalidParams, "Invalid to address");
      to = getAddress(raw.to);
    }
    const dataRaw = raw.data ?? raw.input ?? "0x";
    if (typeof dataRaw !== "string" || !isHex(dataRaw, { strict: true })) throw new ProviderRpcError(ERR.invalidParams, "Invalid data");
    const data = dataRaw as Hex;
    const value = raw.value === undefined ? 0n : parseQty(raw.value, "value");

    const nonce = parseQty(await deps.rpc(chainId, "eth_getTransactionCount", [from, "pending"]), "nonce");
    let gas: bigint;
    const given = raw.gas ?? raw.gasLimit;
    if (given !== undefined) {
      gas = parseQty(given, "gas");
    } else {
      const call: Record<string, string> = { from, data, value: qty(value) };
      if (to) call.to = to;
      const estimate = parseQty(await deps.rpc(chainId, "eth_estimateGas", [call]), "gas");
      gas = (estimate * GAS_HEADROOM + 99n) / 100n;
    }
    const fee =
      raw.maxFeePerGas !== undefined
        ? { maxFeePerGas: parseQty(raw.maxFeePerGas, "maxFeePerGas"), maxPriorityFeePerGas: raw.maxPriorityFeePerGas === undefined ? 0n : parseQty(raw.maxPriorityFeePerGas, "maxPriorityFeePerGas") }
        : await fees(chainId);
    if (fee.maxPriorityFeePerGas > fee.maxFeePerGas) throw new ProviderRpcError(ERR.invalidParams, "Priority fee above the fee cap");

    const filled: Record<string, string> = {
      from,
      data,
      value: qty(value),
      gas: qty(gas),
      nonce: qty(nonce),
      maxFeePerGas: qty(fee.maxFeePerGas),
      maxPriorityFeePerGas: qty(fee.maxPriorityFeePerGas),
      chainId: qty(chainId),
    };
    if (to) filled.to = to;
    signerOf(from);
    await deps.review({ origin, chainId, from, kind: "transaction", payload: filled });
    const signed = await signerOf(from).signTransaction({
      type: "eip1559",
      chainId,
      nonce: Number(nonce),
      ...(to ? { to } : {}),
      data,
      value,
      gas,
      maxFeePerGas: fee.maxFeePerGas,
      maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
    });
    return (await deps.rpc(chainId, "eth_sendRawTransaction", [signed])) as Hex;
  }

  async function personalSign(origin: string, params: unknown[]): Promise<Hex> {
    const [a, b] = params;
    // The spec order is [message, address]; some dApps send [address, message].
    const swapped = typeof a === "string" && isAddress(a, { strict: false }) && !(typeof b === "string" && isAddress(b, { strict: false }));
    const message = swapped ? b : a;
    const address = swapped ? a : b;
    if (typeof message !== "string") throw new ProviderRpcError(ERR.invalidParams, "Invalid message");
    const from = authorised(origin, address);
    const text = readableText(message);
    if (text === null) throw new ProviderRpcError(ERR.unauthorized, "Unreadable messages are refused by Qi Wallet");
    signerOf(from);
    await deps.review({ origin, chainId: deps.chainId(), from, kind: "personalSign", payload: message, text });
    return signerOf(from).signMessage({ message: { raw: new TextEncoder().encode(text) } });
  }

  async function signTypedData(origin: string, params: unknown[]): Promise<Hex> {
    const [address, raw] = params;
    const from = authorised(origin, address);
    let typed: unknown = raw;
    if (typeof raw === "string") {
      try {
        typed = JSON.parse(raw);
      } catch {
        throw new ProviderRpcError(ERR.invalidParams, "Invalid typed data");
      }
    }
    if (!isObj(typed) || !isObj(typed.types) || typeof typed.primaryType !== "string" || !isObj(typed.domain) || !isObj(typed.message)) {
      throw new ProviderRpcError(ERR.invalidParams, "Invalid typed data");
    }
    const chainId = deps.chainId();
    // Without a chain id in the domain a signature could be replayed on another chain.
    if (typed.domain.chainId === undefined || parseChainId(typed.domain.chainId) !== chainId) {
      throw new ProviderRpcError(ERR.unauthorized, "Typed data must name the active chain in its domain");
    }
    signerOf(from);
    await deps.review({ origin, chainId, from, kind: "typedData", payload: typed });
    const { EIP712Domain: _domainType, ...types } = typed.types as Record<string, unknown>;
    const domain = { ...typed.domain, chainId };
    return signerOf(from).signTypedData({ domain, types, primaryType: typed.primaryType, message: typed.message } as TypedDataDefinition);
  }

  return async function request(origin: string, args: RequestArgs): Promise<unknown> {
    if (!isObj(args) || typeof args.method !== "string") throw new ProviderRpcError(ERR.invalidParams, "Invalid request");
    const params = paramsOf(args);
    switch (args.method) {
      case "eth_chainId":
        return qty(deps.chainId());
      case "net_version":
        return String(deps.chainId());
      case "eth_accounts":
        return deps.accounts(origin);
      case "eth_requestAccounts": {
        const current = deps.accounts(origin);
        return current.length > 0 ? current : deps.connect(origin);
      }
      case "wallet_requestPermissions": {
        const wanted = params[0];
        if (!isObj(wanted) || !("eth_accounts" in wanted)) throw new ProviderRpcError(ERR.invalidParams, "Only eth_accounts can be requested");
        const current = deps.accounts(origin);
        return permission(origin, current.length > 0 ? current : await deps.connect(origin));
      }
      case "wallet_getPermissions":
        return permission(origin, deps.accounts(origin));
      case "wallet_revokePermissions":
        await deps.disconnect(origin);
        return null;
      case "wallet_switchEthereumChain":
      case "wallet_addEthereumChain": {
        const p = params[0];
        if (!isObj(p)) throw new ProviderRpcError(ERR.invalidParams, "Invalid chain parameters");
        const id = parseChainId(p.chainId);
        requireChain(id);
        if (id !== deps.chainId()) await deps.switchChain(id);
        return null;
      }
      case "eth_sendTransaction":
        return sendTransaction(origin, params[0]);
      case "personal_sign":
        return personalSign(origin, params);
      case "eth_signTypedData_v4":
        return signTypedData(origin, params);
      case "web3_clientVersion":
        return "QiWallet/0.1";
      default:
        if (READ_METHODS.has(args.method)) return deps.rpc(deps.chainId(), args.method, params);
        if (REFUSED_METHODS.has(args.method)) throw new ProviderRpcError(ERR.unsupported, `${args.method} is refused by Qi Wallet`);
        throw new ProviderRpcError(ERR.unsupported, `${args.method} is not supported by Qi Wallet`);
    }
  };
}
