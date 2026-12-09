// Rebuilds probe/transfer-probe.json from TransferProbe.sol.
// Usage: npm install --prefix <tmp> solc@0.8.30, then
//   NODE_PATH=<tmp>/node_modules node packages/risk-engine/probe/compile.mjs
// The output is committed so that the engine needs no compiler at runtime.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const solc = require("solc");
const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "TransferProbe.sol"), "utf8");

const input = {
  language: "Solidity",
  sources: { "TransferProbe.sol": { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "paris",
    metadata: { bytecodeHash: "none" },
    outputSelection: { "*": { TransferProbe: ["evm.deployedBytecode.object", "abi"] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors ?? []).filter((e) => e.severity === "error");
if (errors.length > 0) {
  process.stderr.write(errors.map((e) => e.formattedMessage).join("\n"));
  process.exit(1);
}
const contract = output.contracts["TransferProbe.sol"].TransferProbe;
const artifact = {
  compiler: solc.version(),
  settings: { optimizer: input.settings.optimizer, evmVersion: input.settings.evmVersion },
  abi: contract.abi,
  runtimeBytecode: `0x${contract.evm.deployedBytecode.object}`,
};
writeFileSync(join(here, "transfer-probe.json"), `${JSON.stringify(artifact, null, 2)}\n`);
process.stdout.write(`compiled with ${artifact.compiler}, ${(artifact.runtimeBytecode.length - 2) / 2} bytes\n`);
