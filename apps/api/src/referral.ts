import { keccak256, toBytes, verifyMessage, type Address, type Hex } from "viem";
import { z } from "zod";
import { BRAND, errorKind, type Logger } from "@qi/core";
import { readJsonFile, ThrottledWriter } from "./persist";
import { ApiFailure } from "./routing";

export interface ReferralResponse {
  /** Null until the address registers its code with `register`. */
  code: string | null;
  invited: number;
  /** 1-based position among all registered codes, most invites first; null with no invites yet. */
  rank: number | null;
  /** Registered codes. */
  total: number;
}

export interface ClaimRequest {
  code: string;
  address: Address;
  signature: Hex;
}

export interface ClaimResponse {
  code: string;
  invited: number;
}

export interface LeaderboardResponse {
  entries: { code: string; invited: number }[];
}

export interface ReferralApi {
  /** Read-only: never creates a code. */
  lookup(address: Address): Promise<ReferralResponse>;
  /** Creates the address's code if it has none, then answers like `lookup`. */
  register(address: Address): Promise<ReferralResponse & { code: string }>;
  claim(request: ClaimRequest): Promise<ClaimResponse>;
  leaderboard(): Promise<LeaderboardResponse>;
}

const LEADERBOARD_SIZE = 20;
const SAVE_INTERVAL_MS = 5_000;
export const REFERRAL_CODE = /^[0-9a-f]{8}$/;

/** keccak256 of the tagged, lowercased address: the code is its first 8 hex characters. */
function addressDigest(address: string): Hex {
  return keccak256(toBytes(`qi-invite:${address.toLowerCase()}`));
}

export function referralCode(address: string): string {
  return addressDigest(address).slice(2, 10);
}

export function claimMessage(code: string): string {
  return `Join Quantum Invite on ${BRAND.name} with code ${code}`;
}

interface CodeEntry {
  registeredAt: number;
  invited: number;
}

const Stored = z.object({
  version: z.literal(1),
  codes: z.array(z.object({ code: z.string().regex(REFERRAL_CODE), registeredAt: z.number().nonnegative(), invited: z.number().int().nonnegative() })).max(5_000_000),
  claims: z.array(z.object({ key: z.string().regex(/^0x[0-9a-f]{64}$/), code: z.string().regex(REFERRAL_CODE) })).max(5_000_000),
});

/**
 * Quantum Invite state. Codes and claims are kept by digest, never by address: a claimer is stored
 * as the full keccak digest whose prefix is that claimer's own code.
 */
export class ReferralStore implements ReferralApi {
  private readonly codes = new Map<string, CodeEntry>();
  private readonly claims = new Map<string, string>();
  private readonly writer: ThrottledWriter | null;
  private readonly ready: Promise<void>;

  constructor(
    private readonly file: string | null,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {
    this.writer = file ? new ThrottledWriter(file, () => this.serialize(), SAVE_INTERVAL_MS, (error) => logger.warn({ kind: errorKind(error) }, "referral save failed")) : null;
    this.ready = this.load();
  }

  async lookup(address: Address): Promise<ReferralResponse> {
    await this.ready;
    const code = referralCode(address);
    const entry = this.codes.get(code);
    if (!entry) return { code: null, invited: 0, rank: null, total: this.codes.size };
    return this.standing(code, entry);
  }

  async register(address: Address): Promise<ReferralResponse & { code: string }> {
    await this.ready;
    const code = referralCode(address);
    let entry = this.codes.get(code);
    if (!entry) {
      entry = { registeredAt: this.now(), invited: 0 };
      this.codes.set(code, entry);
      this.writer?.schedule();
    }
    return this.standing(code, entry);
  }

  async claim(request: ClaimRequest): Promise<ClaimResponse> {
    await this.ready;
    const code = request.code.toLowerCase();
    const valid = await verifyMessage({ address: request.address, message: claimMessage(code), signature: request.signature }).catch(() => false);
    if (!valid) throw new ApiFailure(400, "error_signature_invalid");
    if (referralCode(request.address) === code) throw new ApiFailure(400, "error_self_referral");
    const entry = this.codes.get(code);
    if (!entry) throw new ApiFailure(400, "error_code_unknown");
    const key = addressDigest(request.address);
    if (this.claims.has(key)) throw new ApiFailure(409, "error_already_claimed");
    this.claims.set(key, code);
    entry.invited += 1;
    this.writer?.schedule();
    return { code, invited: entry.invited };
  }

  async leaderboard(): Promise<LeaderboardResponse> {
    await this.ready;
    const entries = [...this.codes.entries()]
      .filter(([, e]) => e.invited > 0)
      .sort(([, a], [, b]) => b.invited - a.invited || a.registeredAt - b.registeredAt)
      .slice(0, LEADERBOARD_SIZE)
      .map(([code, e]) => ({ code, invited: e.invited }));
    return { entries };
  }

  async flush(): Promise<void> {
    await this.ready;
    await this.writer?.flush();
  }

  /** A code with no invites has no rank: being first to register is not a position earned. */
  private standing(code: string, entry: CodeEntry): ReferralResponse & { code: string } {
    if (entry.invited === 0) return { code, invited: 0, rank: null, total: this.codes.size };
    let ahead = 0;
    for (const [other, e] of this.codes) {
      if (other !== code && (e.invited > entry.invited || (e.invited === entry.invited && e.registeredAt < entry.registeredAt))) ahead += 1;
    }
    return { code, invited: entry.invited, rank: ahead + 1, total: this.codes.size };
  }

  private serialize(): unknown {
    return {
      version: 1,
      codes: [...this.codes.entries()].map(([code, e]) => ({ code, registeredAt: e.registeredAt, invited: e.invited })),
      claims: [...this.claims.entries()].map(([key, code]) => ({ key, code })),
    };
  }

  private async load(): Promise<void> {
    if (!this.file) return;
    const raw = await readJsonFile(this.file);
    if (raw === null) return;
    const parsed = Stored.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn({ issues: parsed.error.issues.length }, "referral file ignored");
      return;
    }
    for (const c of parsed.data.codes) this.codes.set(c.code, { registeredAt: c.registeredAt, invited: c.invited });
    for (const c of parsed.data.claims) this.claims.set(c.key, c.code);
  }
}
