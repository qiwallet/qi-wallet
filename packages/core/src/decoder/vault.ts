import { decodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { QUANTUM_VAULT_V3_ABI } from "../abi/quantumVaultV3";
import type { VaultIntent } from "./types";

/** Action ids of `quantumSend`, as in QuantumVaultV3. */
const SEND: Record<number, VaultIntent["action"] | undefined> = { 1: "to_vault", 2: "send", 3: "cancel_exit", 4: "rotate" };

/**
 * Reads a call to the Quantum Vault. Only for an address the registry names as the vault: some of
 * its selectors, `deposit()` among them, are shared with unrelated contracts. Null when the call is
 * not one the app makes, so the caller keeps treating it as an unknown contract call.
 */
export function decodeVaultCall(vault: Address, data: Hex, value: string): VaultIntent | null {
  const intent = (action: VaultIntent["action"], to: Address | null = null, amount = value): VaultIntent => ({ type: "vault", action, vault, to, amount });
  let call;
  try {
    call = decodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, data });
  } catch {
    return null;
  }
  switch (call.functionName) {
    case "open":
      return intent("open");
    case "deposit":
      return intent("deposit");
    case "depositTo":
      return intent("deposit_to", getAddress(call.args[0]));
    case "requestClassicalExit":
      return intent("exit_request", getAddress(call.args[0]));
    case "executeClassicalExit":
      return intent("exit_finish");
    case "quantumSend": {
      const request = call.args[0];
      const action = SEND[request.action];
      if (!action) return null;
      const moves = action === "send" || action === "to_vault";
      return intent(action, moves ? getAddress(request.to) : null, moves ? request.amount.toString() : "0");
    }
    default:
      return null;
  }
}
