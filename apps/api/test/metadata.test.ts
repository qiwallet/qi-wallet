import { describe, expect, it } from "vitest";
import { cleanDescription, cleanName, cleanSymbol, normalizeLogo, normalizeSocials } from "../src/launchpad/metadata";

describe("token metadata", () => {
  it("serves logos over https only", () => {
    expect(normalizeLogo("ipfs://bafybeicsccpzm2j6foicaz7oot572knvs2ebnkxuxsl5zqyw5e7tm544n4")).toBe("https://ipfs.io/ipfs/bafybeicsccpzm2j6foicaz7oot572knvs2ebnkxuxsl5zqyw5e7tm544n4");
    expect(normalizeLogo("ipfs://ipfs/QmdeYaZPszXc7BTygBorEcjMZKShxFa8PUHCjMC3xxjuUT/logo.png")).toBe("https://ipfs.io/ipfs/QmdeYaZPszXc7BTygBorEcjMZKShxFa8PUHCjMC3xxjuUT/logo.png");
    expect(normalizeLogo("QmdeYaZPszXc7BTygBorEcjMZKShxFa8PUHCjMC3xxjuUT")).toBe("https://ipfs.io/ipfs/QmdeYaZPszXc7BTygBorEcjMZKShxFa8PUHCjMC3xxjuUT");
    expect(normalizeLogo("https://ipfs.io/ipfs/QmdeYaZPszXc7BTygBorEcjMZKShxFa8PUHCjMC3xxjuUT")).toBe("https://ipfs.io/ipfs/QmdeYaZPszXc7BTygBorEcjMZKShxFa8PUHCjMC3xxjuUT");
    expect(normalizeLogo("http://example.org/a.png")).toBe("https://example.org/a.png");
    for (const bad of ["", "   ", "javascript:alert(1)", "data:image/png;base64,AAAA", "ipfs://not-a-cid", "ftp://x.org/a.png", "https://user:pw@x.org/a.png", `https://x.org/${"a".repeat(600)}`, undefined]) {
      expect(normalizeLogo(bad)).toBeNull();
    }
  });

  it("keeps only https social links and reads bare domains as https", () => {
    expect(normalizeSocials(["https://x.com/someone/status/1?s=20", "", "", "useshader.online", ""])).toEqual({
      twitter: "https://x.com/someone/status/1?s=20",
      website: "https://useshader.online/",
    });
    expect(normalizeSocials(["@handle", "t.me/group", "http://insecure.example", "javascript:alert(1)", " "])).toEqual({ telegram: "https://t.me/group" });
    expect(normalizeSocials([])).toEqual({});
  });

  it("strips control characters and caps lengths", () => {
    expect(cleanName("  My\u0000 Token\n ")).toBe("My Token");
    expect(cleanSymbol(" T K\u0007N ")).toBe("TKN");
    expect(cleanName("n".repeat(100))).toHaveLength(64);
    expect(cleanSymbol("S".repeat(40))).toHaveLength(24);
    expect(cleanDescription("line one\r\nline two\u0000")).toBe("line one\nline two");
    expect(cleanDescription("d".repeat(2000))).toHaveLength(1000);
    expect(cleanName(undefined)).toBe("");
  });
});
