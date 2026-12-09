import { getAddress, hexToBytes, keccak256, type Address, type Hex } from "viem";

const OP_PUSH1 = 0x60;
const OP_PUSH4 = 0x63;
const OP_PUSH32 = 0x7f;
const OP_DELEGATECALL = 0xf4;

/** Walks the code once, skipping PUSH data so that constants are never read as opcodes. */
function walk(code: Uint8Array, visit: (op: number, at: number) => void): void {
  for (let i = 0; i < code.length; i += 1) {
    const op = code[i]!;
    visit(op, i);
    if (op >= OP_PUSH1 && op <= OP_PUSH32) i += op - OP_PUSH1 + 1;
  }
}

/** Every 4-byte constant pushed by PUSH4: a superset of the dispatcher's function selectors. */
export function pushedSelectors(code: Hex): Set<string> {
  const bytes = hexToBytes(code);
  const out = new Set<string>();
  walk(bytes, (op, at) => {
    if (op === OP_PUSH4 && at + 4 < bytes.length) {
      let s = "0x";
      for (let k = 1; k <= 4; k += 1) s += bytes[at + k]!.toString(16).padStart(2, "0");
      out.add(s);
    }
  });
  return out;
}

export function hasDelegatecall(code: Hex): boolean {
  let found = false;
  walk(hexToBytes(code), (op) => {
    if (op === OP_DELEGATECALL) found = true;
  });
  return found;
}

const MINIMAL_PROXY = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/;
const DELEGATED_ACCOUNT = /^0xef0100([0-9a-f]{40})$/;

/** EIP-1167 minimal proxy target, or null. */
export function minimalProxyTarget(code: Hex): Address | null {
  const m = MINIMAL_PROXY.exec(code.toLowerCase());
  return m ? getAddress(`0x${m[1]}`) : null;
}

/** EIP-7702 delegation designator target, or null. */
export function delegatedTarget(code: Hex): Address | null {
  const m = DELEGATED_ACCOUNT.exec(code.toLowerCase());
  return m ? getAddress(`0x${m[1]}`) : null;
}

export interface CodeTemplate {
  codeLength: number;
  immutableOffsets: readonly number[];
  maskedKeccak: Hex;
}

export interface TemplateMatch {
  matched: boolean;
  /** The 32-byte immutable words, keyed by offset, when the template matched. */
  immutables: Record<number, Hex>;
}

/**
 * Matches runtime code against a template whose immutables (PUSH32 operands filled at deploy
 * time) are zeroed before hashing. Each listed offset must be preceded by a PUSH32 opcode, so a
 * contract cannot pass by moving bytes around the masked words.
 */
export function matchTemplate(code: Hex, template: CodeTemplate): TemplateMatch {
  const bytes = hexToBytes(code);
  if (bytes.length !== template.codeLength) return { matched: false, immutables: {} };
  const masked = new Uint8Array(bytes);
  const immutables: Record<number, Hex> = {};
  for (const offset of template.immutableOffsets) {
    if (offset < 1 || offset + 32 > bytes.length || bytes[offset - 1] !== OP_PUSH32) return { matched: false, immutables: {} };
    let word = "0x";
    for (let k = 0; k < 32; k += 1) word += bytes[offset + k]!.toString(16).padStart(2, "0");
    immutables[offset] = word as Hex;
    masked.fill(0, offset, offset + 32);
  }
  if (keccak256(masked) !== template.maskedKeccak.toLowerCase()) return { matched: false, immutables: {} };
  return { matched: true, immutables };
}

/** The low 20 bytes of a 32-byte word as a checksummed address. */
export function wordToAddress(word: Hex): Address {
  return getAddress(`0x${word.slice(-40)}`);
}
