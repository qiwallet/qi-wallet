import { decodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { BATCH_ABI } from "./abis";
import type { StealthIntent } from "./types";

const ABI = parseAbi([
  "function registerKeys(uint256 schemeId, bytes stealthMetaAddress)",
  "function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)",
]);

/** A new key for private receiving. Only for an address the registry names as the key registry. */
export function decodeStealthRegister(data: Hex): StealthIntent | null {
  try {
    const call = decodeFunctionData({ abi: ABI, data });
    return call.functionName === "registerKeys" ? { type: "stealth", action: "register", to: null, amount: "0" } : null;
  } catch {
    return null;
  }
}

/**
 * A private payment: one plain transfer and the announcement of that same address, nothing else.
 * Anything that differs in any part stays a batch, judged action by action. The batch contract
 * itself refuses a transaction whose value differs from the sum of its calls.
 */
export function decodeStealthPayment(announcer: Address, data: Hex): StealthIntent | null {
  try {
    const batch = decodeFunctionData({ abi: BATCH_ABI, data });
    if (batch.functionName !== "aggregate3Value") return null;
    const [pay, note, ...rest] = batch.args[0];
    if (!pay || !note || rest.length > 0 || pay.allowFailure || note.allowFailure) return null;
    if (pay.callData !== "0x" || note.value !== 0n || getAddress(note.target) !== announcer) return null;
    const call = decodeFunctionData({ abi: ABI, data: note.callData });
    if (call.functionName !== "announce" || getAddress(call.args[1]) !== getAddress(pay.target)) return null;
    return { type: "stealth", action: "send", to: getAddress(pay.target), amount: pay.value.toString() };
  } catch {
    return null;
  }
}
