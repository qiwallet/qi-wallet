import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { noopLogger } from "@qi/core";
import sharp from "sharp";
import { httpsImageFetcher, isPrivateAddress, LOGO_PIXELS, logoCandidates, LogoProxy, sharpResizer, sniffImage, type ImageFetcher } from "../src/launchpad/logos";

const CID = "bafybeib2aspxbl443kxnvf5vuhq6pfcfeotm5pcw66sy25qlhodwpsjdsq";
const TOKEN: Address = "0x51250B135174Ca09450EC01c4afF73CF69DBb590";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

describe("logo candidates", () => {
  it("routes an IPFS reference through every public gateway, then the recorded host", () => {
    const viaGateway = logoCandidates(`https://ipfs.io/ipfs/${CID}`);
    expect(viaGateway[0]).toBe(`https://gateway.pinata.cloud/ipfs/${CID}`);
    expect(viaGateway).toHaveLength(5);
    expect(viaGateway).toContain(`https://ipfs.io/ipfs/${CID}`);
    const dedicated = logoCandidates(`https://some-node.example/ipfs/${CID}/logo.png`);
    expect(dedicated).toHaveLength(6);
    expect(dedicated[1]).toBe(`https://w3s.link/ipfs/${CID}/logo.png`);
    expect(dedicated.at(-1)).toBe(`https://some-node.example/ipfs/${CID}/logo.png`);
    expect(logoCandidates(`https://${CID}.ipfs.dweb.link/`)[0]).toBe(`https://gateway.pinata.cloud/ipfs/${CID}`);
  });

  it("keeps a plain https URL as recorded and refuses anything else", () => {
    expect(logoCandidates("https://images.example/a.png?w=800")).toEqual(["https://images.example/a.png?w=800"]);
    expect(logoCandidates("http://images.example/a.png")).toEqual([]);
    expect(logoCandidates("https://user:pw@images.example/a.png")).toEqual([]);
    expect(logoCandidates("javascript:alert(1)")).toEqual([]);
    expect(logoCandidates("not a url")).toEqual([]);
  });
});

describe("image checks", () => {
  it("recognises raster images by signature and refuses everything else", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(JPEG)).toBe("image/jpeg");
    expect(sniffImage(Buffer.from("GIF89a....."))).toBe("image/gif");
    expect(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from("<html>"))).toBeNull();
  });

  it("treats loopback, private, link-local, shared and mapped addresses as private", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "not-an-ip"]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ["104.16.1.1", "8.8.8.8", "2606:4700::1111"]) expect(isPrivateAddress(a), a).toBe(false);
  });

  it("never connects to http, literal addresses, other ports or names that resolve to private addresses", async () => {
    const fetchImage = httpsImageFetcher();
    const signal = AbortSignal.timeout(5_000);
    for (const url of ["http://images.example/a.png", "https://127.0.0.1/a.png", "https://[::1]/a.png", "https://images.example:8443/a.png", "https://localhost/a.png"]) {
      expect(await fetchImage(url, signal), url).toBeNull();
    }
  });
});

describe("logo proxy", () => {
  function proxy(source: string | null, fetchImage: ImageFetcher, dir: string | null = null, now = () => 1_000) {
    return new LogoProxy({ source: () => source, dir, logger: noopLogger, fetchImage, now });
  }

  it("takes the first gateway that answers and serves later requests from the disk cache", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "logos-")), "logos");
    const asked: string[] = [];
    const fetchImage: ImageFetcher = async (url) => {
      asked.push(url);
      return url.startsWith("https://gateway.pinata.cloud/") ? null : { body: PNG, type: "image/png" };
    };
    const p = proxy(`https://ipfs.io/ipfs/${CID}`, fetchImage, dir);
    const [a, b] = await Promise.all([p.get(TOKEN), p.get(TOKEN)]);
    expect(a?.type).toBe("image/png");
    expect(b?.body.equals(PNG)).toBe(true);
    expect(asked.filter((u) => u.startsWith("https://w3s.link/"))).toHaveLength(1);
    expect(readdirSync(dir)).toHaveLength(1);
    const fresh = proxy(`https://ipfs.io/ipfs/${CID}`, async () => {
      throw new Error("must not fetch");
    }, dir);
    expect((await fresh.get(TOKEN))?.body.equals(PNG)).toBe(true);
  }, 15_000);

  it("remembers a miss for a while and never fetches for a token without a recorded logo", async () => {
    let clock = 1_000;
    let calls = 0;
    const p = proxy("https://images.example/a.png", async () => (calls++, null), null, () => clock);
    expect(await p.get(TOKEN)).toBeNull();
    expect(await p.get(TOKEN)).toBeNull();
    expect(calls).toBe(1);
    clock += 16 * 60_000;
    expect(await p.get(TOKEN)).toBeNull();
    expect(calls).toBe(2);
    const none = proxy(null, async () => {
      throw new Error("must not fetch");
    });
    expect(await none.get(TOKEN)).toBeNull();
  });

  it("keeps the in-memory cache within its byte budget", async () => {
    let n = 0;
    const big = Buffer.concat([PNG, Buffer.alloc(600)]);
    const p = new LogoProxy({ source: () => `https://images.example/${n}.png`, dir: null, logger: noopLogger, memoryBytes: 1_000, fetchImage: async () => ({ body: big, type: "image/png" }) });
    await p.get(TOKEN);
    n = 1;
    await p.get(TOKEN);
    n = 0;
    let fetched = false;
    const again = await new LogoProxy({ source: () => "x", dir: null, logger: noopLogger, fetchImage: async () => ((fetched = true), null) }).get(TOKEN);
    expect(again).toBeNull();
    expect(fetched).toBe(false);
  });
});

describe("logo resizer", () => {
  it("shrinks a large image to a small square WebP before it is cached and served", async () => {
    // Noise does not compress, so this PNG is about as heavy as the largest launch artwork seen (2.3 MB).
    const large = await sharp({ create: { width: 1000, height: 800, channels: 3, background: "#000000", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toBuffer();
    const dir = join(mkdtempSync(join(tmpdir(), "logos-")), "logos");
    const p = new LogoProxy({ source: () => "https://images.example/big.png", dir, logger: noopLogger, resize: sharpResizer(), fetchImage: async () => ({ body: large, type: "image/png" }) });
    const served = await p.get(TOKEN);
    expect(served?.type).toBe("image/webp");
    expect(served!.body.length).toBeLessThan(large.length / 20);
    const meta = await sharp(served!.body).metadata();
    expect([meta.width, meta.height]).toEqual([LOGO_PIXELS, LOGO_PIXELS]);
    const fromDisk = await new LogoProxy({ source: () => "https://images.example/big.png", dir, logger: noopLogger, resize: sharpResizer(), fetchImage: async () => {
      throw new Error("must not fetch");
    } }).get(TOKEN);
    expect(fromDisk?.type).toBe("image/webp");
  }, 20_000);

  it("shrinks an image cached at full size earlier without fetching it again", async () => {
    const large = await sharp({ create: { width: 900, height: 900, channels: 3, background: "#000000", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).png().toBuffer();
    const dir = join(mkdtempSync(join(tmpdir(), "logos-")), "logos");
    const failing = new LogoProxy({ source: () => "https://images.example/huge.png", dir, logger: noopLogger, resize: async () => null, fetchImage: async () => ({ body: large, type: "image/png" }) });
    expect((await failing.get(TOKEN))?.type).toBe("image/png");
    const working = new LogoProxy({ source: () => "https://images.example/huge.png", dir, logger: noopLogger, resize: sharpResizer(), fetchImage: async () => {
      throw new Error("must not fetch");
    } });
    expect((await working.get(TOKEN))?.type).toBe("image/webp");
    expect(readdirSync(dir)).toHaveLength(1);
  }, 20_000);

  it("serves the image as fetched when it cannot be decoded", async () => {
    const p = new LogoProxy({ source: () => "https://images.example/odd.png", dir: null, logger: noopLogger, resize: sharpResizer(), fetchImage: async () => ({ body: PNG, type: "image/png" }) });
    expect((await p.get(TOKEN))?.body.equals(PNG)).toBe(true);
  });
});
