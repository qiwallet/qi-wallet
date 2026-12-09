// Opt-in live smoke run against a running API: node apps/api/scripts/smoke.mjs <baseUrl> <token> [...]
// Prints status, duration and a short summary per call. Makes real network calls through the API.
const [base = "http://127.0.0.1:8787", ...args] = process.argv.slice(2);
const tokens = args.filter((a) => !a.startsWith("radar:"));
const radar = args.filter((a) => a.startsWith("radar:")).map((a) => a.slice(6));

async function call(path) {
  const started = Date.now();
  const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(30_000) });
  const body = await res.json();
  return { status: res.status, ms: Date.now() - started, body };
}

function out(line) {
  process.stdout.write(`${line}\n`);
}

const health = await call("/api/health");
out(`health ${health.status} ${health.ms}ms ${JSON.stringify(health.body)}`);

for (const token of tokens) {
  const r = await call(`/api/token/${token}`);
  const checks = (r.body.checks ?? []).map((c) => `${c.id}=${c.status}:${c.code}${Object.keys(c.params).length ? JSON.stringify(c.params) : ""}`);
  out(`token ${r.status} ${r.ms}ms verdict=${r.body.verdict} symbol=${r.body.token?.symbol}`);
  for (const c of checks) out(`  ${c}`);
}

for (const address of radar) {
  const r = await call(`/api/radar/${address}`);
  out(`radar ${r.status} ${r.ms}ms partial=${r.body.partial} scores=${JSON.stringify(r.body.scores)}`);
  for (const c of r.body.chains ?? []) {
    out(`  chain ${c.chainId} ok=${c.ok} nonce=${c.nonce} type=${c.accountType} approvals=${c.approvals.status}:${c.approvals.items.length} poisoning=${c.poisoning.status}:${c.poisoning.suspects.length}`);
  }
  out(`  findings ${(r.body.findings ?? []).map((f) => f.code).join(", ")}`);
}
