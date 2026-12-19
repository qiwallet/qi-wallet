import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { API_ORIGIN } from "../src/shared/config";
// @ts-expect-error build script without types
import { zip } from "../scripts/zip.mjs";

const manifest = JSON.parse(readFileSync(new URL("../src/manifest.json", import.meta.url), "utf8")) as Record<string, unknown> & { content_security_policy: { extension_pages: string } };

describe("manifest", () => {
  it("asks for storage, alarms and our own host only", () => {
    expect(manifest.permissions).toEqual(["storage", "alarms"]);
    expect(manifest.host_permissions).toEqual([`${API_ORIGIN}/*`]);
    expect(manifest).not.toHaveProperty("externally_connectable");
    expect(manifest).not.toHaveProperty("web_accessible_resources");
  });

  it("runs no remote code and fits the store's limits", () => {
    const csp = manifest.content_security_policy.extension_pages;
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain(`connect-src ${API_ORIGIN};`);
    expect(csp).not.toContain("unsafe-eval");
    expect(String(manifest.description).length).toBeLessThanOrEqual(132);
  });
});

describe("zip", () => {
  it("gives the same bytes for the same files in any order, and they unpack", () => {
    const a = { name: "a.txt", data: Buffer.from("hello hello hello") };
    const b = { name: "dir/b.txt", data: Buffer.from("world") };
    const bytes: Buffer = zip([a, b]);
    expect(bytes.equals(zip([b, a]) as Buffer)).toBe(true);
    const nameLength = bytes.readUInt16LE(26);
    const packed = bytes.readUInt32LE(18);
    expect(inflateRawSync(bytes.subarray(30 + nameLength, 30 + nameLength + packed)).toString()).toBe("hello hello hello");
  });
});
