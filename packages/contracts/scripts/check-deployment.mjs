#!/usr/bin/env node
/**
 * Checks a deployment JSON written by `script/DeployFactory.s.sol` before anyone copies it
 * into the app or the indexer (ADR 0061). The "Deploy contracts" workflow and
 * `pnpm rehearse:fuji` both run it.
 *
 *   node scripts/check-deployment.mjs <file.json> --network fuji|mainnet
 *
 * Needs: `circleFactory` a non-zero address; `fromBlock` a whole number above 0 (the indexer's
 * FROM_BLOCK and packages/sdk read it as a number); `usdt` the faucet token on Fuji (non-zero),
 * C-Chain USDt or zero on mainnet (ADR 0046, 0050). No dependencies.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = /^0x0{40}$/i;
const MAINNET_USDT = "0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7";

/**
 * Problems with a parsed deployment file; empty means it's good to commit.
 * @param {unknown} d
 * @param {string} network fuji or mainnet
 * @returns {string[]}
 */
export function checkDeployment(d, network) {
  if (!d || typeof d !== "object") return ["The file isn't a JSON object."];
  const { circleFactory, usdt, fromBlock } = /** @type {Record<string, unknown>} */ (d);
  const problems = [];
  if (
    typeof circleFactory !== "string" ||
    !ADDRESS.test(circleFactory) ||
    ZERO.test(circleFactory)
  ) {
    problems.push(`circleFactory isn't a deployed address (${JSON.stringify(circleFactory)}).`);
  }
  if (typeof fromBlock !== "number" || !Number.isSafeInteger(fromBlock) || fromBlock <= 0) {
    problems.push(`fromBlock must be a whole number above 0 (${JSON.stringify(fromBlock)}).`);
  }
  if (typeof usdt !== "string" || !ADDRESS.test(usdt)) {
    problems.push(`usdt isn't an address (${JSON.stringify(usdt)}).`);
  } else if (network === "fuji" && ZERO.test(usdt)) {
    problems.push("usdt is zero on Fuji: the faucet test USDT wasn't deployed (DEPLOY_MOCK_USDT).");
  } else if (network === "mainnet" && !ZERO.test(usdt) && usdt.toLowerCase() !== MAINNET_USDT) {
    problems.push(`usdt on mainnet must be C-Chain USDt or zero, not ${usdt}.`);
  }
  if (network !== "fuji" && network !== "mainnet") {
    problems.push(`Unknown network "${network}". Use fuji or mainnet.`);
  }
  return problems;
}

// Run directly (not imported).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const file = argv.find((a) => !a.startsWith("--") && argv[argv.indexOf(a) - 1] !== "--network");
  const i = argv.indexOf("--network");
  const network = i === -1 ? (process.env.NETWORK ?? "fuji") : argv[i + 1];
  if (!file) {
    console.error("Usage: node scripts/check-deployment.mjs <file.json> --network fuji|mainnet");
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`Couldn't read ${file}: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  const problems = checkDeployment(parsed, network);
  if (problems.length) {
    console.error(`${file} isn't a good ${network} deployment:`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(
    `${file}: circleFactory ${parsed.circleFactory}, usdt ${parsed.usdt}, fromBlock ${parsed.fromBlock}`,
  );
}
