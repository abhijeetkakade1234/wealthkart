// Refuses to deploy the indexer with placeholder settings (ADR 0061). One copy of the check,
// called by the "Deploy indexer" workflow and by `pnpm rehearse:fuji`, so the two can't drift.
// No dependencies.
//
//   node scripts/check-deploy-config.mjs --network fuji [--config wrangler.toml]
//
// Reads only the chosen network's part of wrangler.toml: the top section for fuji (everything
// before the first [env.*] line), [env.mainnet] up to [env.e2e] for mainnet. Exits 1 with a plain
// list of what to fix when the D1 database id, the factory address or the start block is still a
// placeholder.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = /^0x0{40}$/i;

/**
 * The lines of wrangler.toml that configure `network`.
 * @param {string} toml
 * @param {"fuji" | "mainnet"} network
 */
export function networkSection(toml, network) {
  const lines = toml.split(/\r?\n/);
  if (network === "fuji") {
    const end = lines.findIndex((l) => /^\[env\./.test(l));
    return (end === -1 ? lines : lines.slice(0, end)).join("\n");
  }
  const start = lines.findIndex((l) => /^\[env\.mainnet/.test(l));
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^\[env\.e2e/.test(l));
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join("\n");
}

/** The quoted value of the first `key = "..."` line, or null. */
function value(section, key) {
  const m = section.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m"));
  return m ? m[1] : null;
}

/**
 * What still needs filling in before `network` can be deployed. Empty means ready.
 * @param {string} toml the whole wrangler.toml
 * @param {string} network fuji or mainnet
 * @returns {string[]}
 */
export function checkDeployConfig(toml, network) {
  if (network !== "fuji" && network !== "mainnet") {
    return [`Unknown network "${network}". Use fuji or mainnet.`];
  }
  const section = networkSection(toml, network);
  if (!section.trim()) return [`wrangler.toml has no settings for ${network}.`];
  const where = network === "fuji" ? "the top section" : "[env.mainnet]";
  const problems = [];

  const db = value(section, "database_id");
  if (!db || db === ZERO_UUID || !UUID.test(db)) {
    problems.push(
      `database_id in ${where} is still the placeholder. Run \`wrangler d1 create\` and paste the id it prints.`,
    );
  }
  const factory = value(section, "FACTORY");
  if (!factory || ZERO_ADDRESS.test(factory) || !ADDRESS.test(factory)) {
    problems.push(
      `FACTORY in ${where} isn't a deployed factory address. Copy circleFactory from the deployment JSON.`,
    );
  }
  const fromBlock = value(section, "FROM_BLOCK");
  if (!fromBlock || !/^\d+$/.test(fromBlock) || BigInt(fromBlock) === 0n) {
    problems.push(
      `FROM_BLOCK in ${where} is 0 or missing. Copy fromBlock from the deployment JSON, or the indexer reads the whole chain from block 0.`,
    );
  }
  return problems;
}

/**
 * `toml` with the chosen network's database_id, FACTORY and FROM_BLOCK replaced, the way the
 * owner fills them in by hand (docs/deploy.md step 3). The rest of the file is untouched. Used by
 * the rehearsal and the tests.
 * @param {string} toml
 * @param {"fuji" | "mainnet"} network
 * @param {{ databaseId: string, factory: string, fromBlock: number | bigint | string }} values
 */
export function fillNetworkSection(toml, network, values) {
  const text = toml.replace(/\r\n/g, "\n");
  const section = networkSection(text, network);
  if (!section) throw new Error(`wrangler.toml has no settings for ${network}.`);
  const set = (part, key, v) => {
    const re = new RegExp(`^(${key}\\s*=\\s*)"[^"]*"`, "m");
    if (!re.test(part)) throw new Error(`No ${key} line in the ${network} settings.`);
    return part.replace(re, (_, lead) => `${lead}"${v}"`);
  };
  let filled = set(section, "database_id", values.databaseId);
  filled = set(filled, "FACTORY", values.factory);
  filled = set(filled, "FROM_BLOCK", String(values.fromBlock));
  return text.replace(section, () => filled);
}

// Run directly (not imported).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const network = arg("--network") ?? process.env.NETWORK ?? "fuji";
  const config =
    arg("--config") ?? join(dirname(fileURLToPath(import.meta.url)), "..", "wrangler.toml");
  const problems = checkDeployConfig(readFileSync(config, "utf8"), network);
  if (problems.length) {
    console.error(`Not ready to deploy the indexer for ${network} (${config}):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`wrangler.toml settings for ${network} are filled in.`);
}
