import type { PasskeyRecord } from "./state";

const b64url = (buf: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(buf instanceof Uint8Array ? buf : new Uint8Array(buf)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const passkeySupported = (): boolean => typeof window.PublicKeyCredential === "function" && !!navigator.credentials;

export async function createPasskey(): Promise<PasskeyRecord> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Qi Wallet" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "Qi Wallet", displayName: "Qi Wallet" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
      attestation: "none",
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("cancelled");
  const spki = (cred.response as AuthenticatorAttestationResponse).getPublicKey();
  if (!spki) throw new Error("no_public_key");
  return { id: b64url(cred.rawId), publicKey: b64url(spki), createdAt: Date.now() };
}

function derToRaw(der: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(64);
  let i = 2;
  for (let part = 0; part < 2; part++) {
    if (der[i] !== 0x02) throw new Error("bad_signature");
    const len = der[i + 1]!;
    let int = der.slice(i + 2, i + 2 + len);
    while (int.length > 32 && int[0] === 0) int = int.slice(1);
    out.set(int, part * 32 + (32 - int.length));
    i += 2 + len;
  }
  return out;
}

export async function verifyPasskey(rec: PasskeyRecord): Promise<boolean> {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge,
      allowCredentials: [{ type: "public-key", id: fromB64url(rec.id) }],
      userVerification: "preferred",
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) return false;
  const res = cred.response as AuthenticatorAssertionResponse;
  const client = JSON.parse(new TextDecoder().decode(res.clientDataJSON)) as { type: string; challenge: string; origin: string };
  if (client.type !== "webauthn.get" || client.challenge !== b64url(challenge) || client.origin !== window.location.origin) return false;
  const key = await crypto.subtle.importKey("spki", fromB64url(rec.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", res.clientDataJSON));
  const auth = new Uint8Array(res.authenticatorData);
  const signed = new Uint8Array(auth.length + clientHash.length);
  signed.set(auth);
  signed.set(clientHash, auth.length);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(new Uint8Array(res.signature)), signed);
}
