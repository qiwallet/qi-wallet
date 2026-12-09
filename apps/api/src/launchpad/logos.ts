import { createHash } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { join } from "node:path";
import type { Address } from "viem";
import { errorKind, type Logger } from "@qi/core";

export interface LogoImage {
  body: Buffer;
  /** Image media type, from the file's own signature. */
  type: string;
}

/** Fetches one https URL as an image, or null when it is not one; never throws for a bad answer. */
export type ImageFetcher = (url: string, signal: AbortSignal) => Promise<LogoImage | null>;

/** Turns a fetched image into the small one that is cached and served, or null when it cannot. */
export type ImageResizer = (image: LogoImage) => Promise<LogoImage | null>;

export interface LogoProxyOptions {
  /** The logo URL recorded in the index for a listed token; the proxy fetches nothing else. */
  source: (token: Address) => string | null;
  /** `${DATA_DIR}/logos`, or null to keep a small cache in memory only. */
  dir: string | null;
  logger: Logger;
  fetchImage?: ImageFetcher;
  /** Shrinks each image before it is cached; null serves images as fetched. */
  resize?: ImageResizer | null;
  maxImageBytes?: number;
  diskBytes?: number;
  memoryBytes?: number;
  now?: () => number;
}

// Launch artwork is often a full-size PNG (one top token's logo is 2.3 MB); it is shrunk before caching.
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/** Edge of the square logo served: the largest one drawn is 56 CSS px, so this covers 3x screens. */
export const LOGO_PIXELS = 168;
/**
 * Decoding stops past this many pixels, so a crafted image cannot exhaust memory. Real launch
 * artwork reaches 7806 x 7806 (61 MP), so the cap sits above that; reads are sequential.
 */
const MAX_INPUT_PIXELS = 120_000_000;
const DISK_BYTES = 500 * 1024 * 1024;
const MEMORY_BYTES = 32 * 1024 * 1024;
const ATTEMPT_TIMEOUT_MS = 12_000;
/** A slow gateway does not hold the next one back: each starts this long after the previous. */
const STAGGER_MS = 2_000;
const MISS_TTL_MS = 15 * 60_000;
const MAX_MISSES = 5_000;
const MAX_REDIRECTS = 3;

/** Public IPFS gateways tried in order for a content-addressed image. */
export const IPFS_GATEWAYS: readonly string[] = [
  "https://gateway.pinata.cloud/ipfs/",
  "https://w3s.link/ipfs/",
  "https://nftstorage.link/ipfs/",
  "https://ipfs.io/ipfs/",
  "https://dweb.link/ipfs/",
];

const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})$/;
const SUBDOMAIN_CID = /^(b[a-z2-7]{50,})\.ipfs\./;
const SAFE_PATH = /^[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;

/**
 * The URLs to try for a recorded logo: an IPFS reference (an /ipfs/<cid> path on any gateway, or a
 * <cid>.ipfs. subdomain) goes through the public gateways, then the recorded host; any other https
 * URL is fetched as recorded. Anything else gives no candidate.
 */
export function logoCandidates(recorded: string): string[] {
  let url: URL;
  try {
    url = new URL(recorded);
  } catch {
    return [];
  }
  if (url.protocol !== "https:" || url.username || url.password) return [];
  let content: string | null = null;
  const path = /^\/ipfs\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (path && CID.test(path[1]!)) content = `${path[1]}${path[2] ?? ""}`;
  const sub = SUBDOMAIN_CID.exec(url.hostname);
  if (!content && sub) content = `${sub[1]}${url.pathname === "/" ? "" : url.pathname}`;
  if (!content) return [url.toString()];
  if (!SAFE_PATH.test(content)) return [];
  const gateways = IPFS_GATEWAYS.map((g) => `${g}${content}`);
  return gateways.includes(url.toString()) ? gateways : [...gateways, url.toString()];
}

/** Media type from the leading bytes; scripts in SVG are why vector images are not accepted. */
export function sniffImage(body: Buffer): string | null {
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "image/jpeg";
  if (body.length >= 6 && (body.subarray(0, 6).toString("latin1") === "GIF87a" || body.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
  if (body.length >= 12 && body.subarray(0, 4).toString("latin1") === "RIFF" && body.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (body.length >= 12 && body.subarray(4, 8).toString("latin1") === "ftyp" && /^(avif|avis)$/.test(body.subarray(8, 12).toString("latin1"))) return "image/avif";
  return null;
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) blocked.addSubnet(net, prefix, "ipv6");

/** True for loopback, private, link-local, shared, documentation, multicast and mapped addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  // IPv4-mapped IPv6 is refused as a whole; listing it in the block list would also match every IPv4 address.
  if (family === 6) return /^::ffff:/i.test(address) || blocked.check(address, "ipv6");
  return true;
}

/** DNS lookup that refuses a name when any of its addresses is private, so a fetch cannot reach the internal network. */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { family: options.family ?? 0, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error, "", 0);
    if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a.address))) {
      return callback(Object.assign(new Error("address not allowed"), { code: "ENOTFOUND" }), "", 0);
    }
    if (options.all) return (callback as unknown as (e: null, list: LookupAddress[]) => void)(null, addresses);
    return callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

function allowedTarget(url: URL): boolean {
  if (url.protocol !== "https:" || url.username || url.password || (url.port !== "" && url.port !== "443")) return false;
  // Literal addresses skip DNS, so they are refused outright.
  return isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0;
}

/** GET over https with the guarded lookup, a size cap and redirects re-checked hop by hop. */
export function httpsImageFetcher(maxBytes: number = MAX_IMAGE_BYTES): ImageFetcher {
  const get = (url: URL, signal: AbortSignal, hops: number): Promise<LogoImage | null> =>
    new Promise((resolve) => {
      if (!allowedTarget(url) || signal.aborted) return resolve(null);
      const req = request(url, { method: "GET", lookup: guardedLookup, signal, headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif" } }, (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (status >= 300 && status < 400 && location && hops < MAX_REDIRECTS) {
          res.resume();
          let next: URL;
          try {
            next = new URL(location, url);
          } catch {
            return resolve(null);
          }
          return resolve(get(next, signal, hops + 1));
        }
        const declared = String(res.headers["content-type"] ?? "").toLowerCase();
        const length = Number(res.headers["content-length"] ?? "0");
        if (status !== 200 || !declared.startsWith("image/") || declared.startsWith("image/svg") || length > maxBytes) {
          res.resume();
          return resolve(null);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy();
            resolve(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          const type = sniffImage(body);
          resolve(type ? { body, type } : null);
        });
        res.on("error", () => resolve(null));
      });
      req.on("error", () => resolve(null));
      req.end();
    });
  return (url, signal) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return Promise.resolve(null);
    }
    return get(parsed, AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]), 0);
  };
}

/** Starts the candidates one after another, STAGGER_MS apart, and keeps the first image that arrives. */
async function firstImage(candidates: readonly string[], fetchImage: ImageFetcher): Promise<LogoImage | null> {
  const controller = new AbortController();
  const attempts = candidates.map(
    (url, i) =>
      new Promise<LogoImage | null>((resolve) => {
        const timer = setTimeout(() => {
          if (controller.signal.aborted) return resolve(null);
          fetchImage(url, controller.signal).then(resolve, () => resolve(null));
        }, i * STAGGER_MS);
        controller.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve(null);
        });
      }),
  );
  try {
    return await new Promise<LogoImage | null>((resolve) => {
      let left = attempts.length;
      if (left === 0) resolve(null);
      for (const attempt of attempts) {
        void attempt.then((image) => {
          if (image) resolve(image);
          else if ((left -= 1) === 0) resolve(null);
        });
      }
    });
  } finally {
    controller.abort();
  }
}

type Sharp = (typeof import("sharp"))["default"];

/**
 * Square WebP of LOGO_PIXELS per side, first frame only, orientation applied. sharp is loaded on
 * first use; when it cannot load, every call answers null and images are served as fetched.
 */
export function sharpResizer(size: number = LOGO_PIXELS): ImageResizer {
  let loading: Promise<Sharp | null> | null = null;
  return async (image) => {
    loading ??= import("sharp")
      .then((mod) => {
        const sharp = mod.default;
        sharp.cache(false);
        sharp.concurrency(1);
        return sharp;
      })
      .catch(() => null);
    const sharp = await loading;
    if (!sharp) return null;
    try {
      const body = await sharp(image.body, { limitInputPixels: MAX_INPUT_PIXELS, animated: false, sequentialRead: true })
        .rotate()
        .resize(size, size, { fit: "cover", position: "centre" })
        .webp({ quality: 82, effort: 4 })
        .toBuffer();
      return { body, type: "image/webp" };
    } catch {
      return null;
    }
  };
}

interface Entry {
  size: number;
  usedAt: number;
}

/**
 * Serves token logos from our own origin, so browsers never contact third-party hosts. Only the
 * URL recorded in the index for a listed token is fetched; each image is shrunk to a small square
 * WebP when a resizer is set, then cached on disk (least
 * recently used evicted past the byte budget) or, without a data directory, in memory. Misses are
 * remembered for a while so a dead link is not fetched on every view.
 */
export class LogoProxy {
  private readonly fetchImage: ImageFetcher;
  private readonly resize: ImageResizer | null;
  private readonly variant: string;
  private readonly maxBytes: number;
  private readonly diskBytes: number;
  private readonly memoryBytes: number;
  private readonly now: () => number;
  private readonly misses = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<LogoImage | null>>();
  private readonly memory = new Map<string, LogoImage & Entry>();
  private disk: Map<string, Entry> | null = null;
  private diskLoading: Promise<Map<string, Entry>> | null = null;

  constructor(private readonly options: LogoProxyOptions) {
    this.maxBytes = options.maxImageBytes ?? MAX_IMAGE_BYTES;
    this.fetchImage = options.fetchImage ?? httpsImageFetcher(this.maxBytes);
    this.resize = options.resize ?? null;
    // Cached files of another variant are never served: the variant is part of the key.
    this.variant = this.resize ? `webp${LOGO_PIXELS}` : "original";
    this.diskBytes = options.diskBytes ?? DISK_BYTES;
    this.memoryBytes = options.memoryBytes ?? MEMORY_BYTES;
    this.now = options.now ?? Date.now;
  }

  async get(token: Address): Promise<LogoImage | null> {
    const recorded = this.options.source(token);
    if (!recorded) return null;
    const key = createHash("sha256").update(`${this.variant}|${recorded}`).digest("hex").slice(0, 40);
    const cached = await this.cached(key);
    if (cached) return cached;
    const missUntil = this.misses.get(key);
    if (missUntil !== undefined && missUntil > this.now()) return null;
    const running = this.inflight.get(key);
    if (running) return running;
    const work = this.load(key, recorded).finally(() => this.inflight.delete(key));
    this.inflight.set(key, work);
    return work;
  }

  private async load(key: string, recorded: string): Promise<LogoImage | null> {
    const image = await firstImage(logoCandidates(recorded), this.fetchImage);
    if (!image || image.body.length > this.maxBytes) {
      this.miss(key);
      return null;
    }
    this.misses.delete(key);
    const served = (this.resize && (await this.resize(image))) || image;
    await this.store(key, served);
    return served;
  }

  private miss(key: string): void {
    if (this.misses.size >= MAX_MISSES) {
      const now = this.now();
      for (const [k, until] of this.misses) if (until <= now || this.misses.size >= MAX_MISSES) this.misses.delete(k);
    }
    this.misses.set(key, this.now() + MISS_TTL_MS);
  }

  /** A cached image the resizer could not shrink earlier (say, before a limit changed) is shrunk now, without fetching again. */
  private async settle(key: string, image: LogoImage): Promise<LogoImage> {
    if (!this.resize || image.type === "image/webp") return image;
    const small = await this.resize(image);
    if (!small) return image;
    await this.store(key, small);
    return small;
  }

  private async cached(key: string): Promise<LogoImage | null> {
    const inMemory = this.memory.get(key);
    if (inMemory) {
      inMemory.usedAt = this.now();
      return this.settle(key, { body: inMemory.body, type: inMemory.type });
    }
    if (!this.options.dir) return null;
    const index = await this.diskIndex();
    const entry = index.get(key);
    if (!entry) return null;
    try {
      const body = await readFile(join(this.options.dir, key));
      const type = sniffImage(body);
      if (!type) throw new Error("not an image");
      entry.usedAt = this.now();
      return await this.settle(key, { body, type });
    } catch {
      index.delete(key);
      return null;
    }
  }

  private async store(key: string, image: LogoImage): Promise<void> {
    if (!this.options.dir) {
      this.memory.set(key, { ...image, size: image.body.length, usedAt: this.now() });
      this.evict(this.memory, this.memoryBytes, (k) => {
        this.memory.delete(k);
      });
      return;
    }
    const dir = this.options.dir;
    try {
      const index = await this.diskIndex();
      const tmp = join(dir, `${key}.${process.pid}.tmp`);
      await writeFile(tmp, image.body);
      await rename(tmp, join(dir, key));
      index.set(key, { size: image.body.length, usedAt: this.now() });
      this.evict(index, this.diskBytes, (k) => {
        index.delete(k);
        void unlink(join(dir, k)).catch(() => undefined);
      });
    } catch (error) {
      this.options.logger.warn({ kind: errorKind(error) }, "logo cache write failed");
    }
  }

  private evict(entries: Map<string, Entry>, budget: number, drop: (key: string) => void): void {
    let total = 0;
    for (const e of entries.values()) total += e.size;
    if (total <= budget) return;
    const oldest = [...entries.entries()].sort((a, b) => a[1].usedAt - b[1].usedAt);
    for (const [k, e] of oldest) {
      if (total <= budget) break;
      drop(k);
      total -= e.size;
    }
  }

  /** The files already on disk, read once; their modification time stands in for the last use. */
  private diskIndex(): Promise<Map<string, Entry>> {
    if (this.disk) return Promise.resolve(this.disk);
    if (!this.diskLoading) {
      const dir = this.options.dir!;
      this.diskLoading = (async () => {
        const index = new Map<string, Entry>();
        await mkdir(dir, { recursive: true });
        for (const name of await readdir(dir)) {
          if (!/^[0-9a-f]{40}$/.test(name)) continue;
          const info = await stat(join(dir, name)).catch(() => null);
          if (info?.isFile()) index.set(name, { size: info.size, usedAt: info.mtimeMs });
        }
        this.disk = index;
        return index;
      })().catch((error: unknown) => {
        this.options.logger.warn({ kind: errorKind(error) }, "logo cache unreadable");
        this.diskLoading = null;
        return new Map<string, Entry>();
      });
    }
    return this.diskLoading;
  }
}
