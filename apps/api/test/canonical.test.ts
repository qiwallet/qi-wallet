import { describe, expect, it } from "vitest";
import { canonicalRedirect } from "../src/app";

describe("canonical host redirect", () => {
  const host = "qiwallet.tech";

  it("moves www and the platform address to the public host, keeping the path", () => {
    expect(canonicalRedirect(host, "www.qiwallet.tech", "/app/radar?x=1")).toBe("https://qiwallet.tech/app/radar?x=1");
    expect(canonicalRedirect(host, "web-production-a1a2fc3c.up.railway.app", "/docs")).toBe("https://qiwallet.tech/docs");
    expect(canonicalRedirect(host, "WWW.QIWALLET.TECH:443", "/")).toBe("https://qiwallet.tech/");
  });

  it("leaves the public host, other hosts, the health check and an unset host alone", () => {
    expect(canonicalRedirect(host, "qiwallet.tech", "/app")).toBeNull();
    expect(canonicalRedirect(host, "localhost:8787", "/app")).toBeNull();
    expect(canonicalRedirect(host, "healthcheck.railway.app", "/api/health")).toBeNull();
    expect(canonicalRedirect(host, "web-production-a1a2fc3c.up.railway.app", "/api/health")).toBeNull();
    expect(canonicalRedirect(null, "www.qiwallet.tech", "/")).toBeNull();
    expect(canonicalRedirect(host, undefined, "/")).toBeNull();
  });
});
