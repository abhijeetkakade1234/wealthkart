#!/usr/bin/env node
/**
 * Deploys CircleFactory to one network with `script/DeployFactory.s.sol` (ADR 0051, 0061).
 * The "Deploy contracts" workflow runs it with `--verify`; `pnpm rehearse:fuji` runs it without,
 * against a local fork of Fuji. One copy of the forge command, so the two can't drift.
 *
 *   NETWORK=fuji DEPLOYER_PRIVATE_KEY=0x... node scripts/deploy.mjs [--verify]
 *
 * Env:
 *   NETWORK               fuji or mainnet (required)
 *   DEPLOYER_PRIVATE_KEY  0x + 64 hex characters (never printed)
 *   FUJI_RPC_URL          default: the public Avalanche Fuji RPC
 *   MAINNET_RPC_URL       default: the public Avalanche C-Chain RPC
 *   CONFIRM_MAINNET       must be "yes" on mainnet (checked by the Solidity script)
 * Fuji deploys the faucet test USDT with the factory; mainnet uses C-Chain USDt (ADR 0050).
 * Finds forge in $FOUNDRY_DIR/bin, ~/.foundry/bin or PATH, like scripts/forge.mjs.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CONTRACTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAINNET_USDT = "0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7";
const NETWORKS = {
  fuji: {
    rpc: process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc",
    verifierUrl: "https://api.routescan.io/v2/network/testnet/evm/43113/etherscan",
    env: { DEPLOY_MOCK_USDT: "true" },
  },
  mainnet: {
    rpc: process.env.MAINNET_RPC_URL || "https://api.avax.network/ext/bc/C/rpc",
    verifierUrl: "https://api.routescan.io/v2/network/mainnet/evm/43114/etherscan",
    env: { USDT_ADDRESS: MAINNET_USDT },
  },
};

function fail(msg) {
  console.error(`[deploy] ${msg}`);
  process.exit(1);
}

function forgeBin() {
  const exe = process.platform === "win32" ? "forge.exe" : "forge";
  for (const dir of [process.env.FOUNDRY_DIR, join(homedir(), ".foundry")]) {
    if (!dir) continue;
    // Git Bash may hand us a POSIX path like /d/tools/foundry.
    const native =
      process.platform === "win32" && /^\/[a-zA-Z]\//.test(dir) ? `${dir[1]}:${dir.slice(2)}` : dir;
    const candidate = join(native, "bin", exe);
    if (existsSync(candidate)) return candidate;
  }
  return "forge";
}

const network = (process.env.NETWORK ?? "").trim();
const target = NETWORKS[network];
if (!target) fail(`NETWORK must be fuji or mainnet, not "${network}".`);
const key = (process.env.DEPLOYER_PRIVATE_KEY ?? "").trim();
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
  fail("DEPLOYER_PRIVATE_KEY must be 0x followed by 64 hex characters.");
}

const args = [
  "script",
  "script/DeployFactory.s.sol",
  "--rpc-url",
  target.rpc,
  "--private-key",
  key,
  "--broadcast",
];
if (process.argv.includes("--verify")) {
  args.push(
    "--verify",
    "--verifier",
    "etherscan",
    "--verifier-url",
    target.verifierUrl,
    "--etherscan-api-key",
    "verifyContract",
  );
}

console.log(`[deploy] ${network}: forge script script/DeployFactory.s.sol (key hidden)`);
const result = spawnSync(forgeBin(), args, {
  cwd: CONTRACTS,
  stdio: "inherit",
  env: { ...process.env, ...target.env },
});
if (result.error) fail(`Could not run forge (${result.error.message}).`);
process.exit(result.status ?? 1);
