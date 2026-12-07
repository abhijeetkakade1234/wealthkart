// `pnpm rehearse:fuji`: a dress rehearsal of the real Fuji deploy on your PC (ADR 0061), so the
// owner's one-time deploy (docs/deploy.md) works first time. One command, free ports, fake money.
//
//  1. anvil as a fork of Fuji (chain id 43113), so real Fuji state (Multicall3, gas limits) is there
//  2. the workflow's deploy script (packages/contracts/scripts/deploy.mjs) minus --verify, with an
//     anvil key; the JSON goes to a temp folder, never to packages/sdk/src/deployments
//  3. the workflow's indexer settings check against the real wrangler.toml (must fail) and a
//     filled temp copy (must pass)
//  4. D1 migrations and the indexer Worker (wrangler dev --local) from that copy, fresh VAPID pair
//  5. the web app built the way Pages builds it, served from apps/web/out
//  6. a Playwright smoke run (e2e/rehearsal.e2e.ts, S-REH-01..08)
//  7. a pass/fail checklist in docs/deploy.md order, then everything is torn down
//
// Options:
//   --no-fork          plain anvil (offline) with the Multicall3 helper instead of a Fuji fork
//   --fork-url <url>   fork another Fuji RPC (default: REHEARSAL_FORK_URL or the public one)
// Ctrl+C at any point stops every process and removes the temp files. REHEARSAL_ARTIFACTS=<dir>
// keeps the logs, the smoke report and Playwright traces there (CI uploads them on failure).
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { mnemonicToAccount } from "viem/accounts";

import { checkDeployment } from "../../../packages/contracts/scripts/check-deployment.mjs";
import { fillNetworkSection } from "../../../workers/indexer/scripts/check-deploy-config.mjs";
import { generateVapidKeys } from "../../../workers/indexer/scripts/vapid-keys.mjs";
import {
  CHAIN_ID,
  REPO_ROOT,
  foundryBin,
  makeRpc,
  waitForRpc,
} from "../e2e/support/local-chain.cjs";
import { MULTICALL3_ADDRESS, MULTICALL3_RUNTIME } from "../e2e/support/multicall3.cjs";
import { findFreePorts } from "../e2e/support/ports.mjs";
import { renderChecklist, runnableWranglerToml, smokeResults } from "./rehearse-lib.mjs";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACTS = join(REPO_ROOT, "packages", "contracts");
const WORKER = join(REPO_ROOT, "workers", "indexer");
const REHEARSAL_CACHE = join(CONTRACTS, "cache", "rehearsal");
const PUBLIC_FUJI_RPC = "https://api.avax-test.network/ext/bc/C/rpc";
/** Anvil account 0's key: public, from the test mnemonic, holds fake money only. */
const ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const TEST_MNEMONIC = "test test test test test test test test test test test junk";
const isWindows = process.platform === "win32";

const argv = process.argv.slice(2);
const fork = !argv.includes("--no-fork");
const forkUrlArg = argv.includes("--fork-url") ? argv[argv.indexOf("--fork-url") + 1] : undefined;
const forkUrl = forkUrlArg || process.env.REHEARSAL_FORK_URL || PUBLIC_FUJI_RPC;

const started = Date.now();
const tmp = mkdtempSync(join(tmpdir(), "wk-rehearse-"));
const children = [];
let stopping = false;
let cronTimer;

/** @type {{ step: string, label: string, status: "pass" | "fail" | "skip" | "todo", detail?: string }[]} */
const checklist = [];
function check(step, label, status, detail) {
  checklist.push({ step, label, status, detail });
  const mark = status === "pass" ? "ok" : status;
  log(`${mark.toUpperCase()}: ${label}${detail ? ` (${detail})` : ""}`);
}

function log(msg) {
  console.log(`[rehearse] ${msg}`);
}

class StepFailed extends Error {}
function fail(step, label, detail) {
  check(step, label, "fail", detail);
  throw new StepFailed(label);
}

// ---- processes ----

/** Quotes an argument for the Windows shell (pnpm is a .cmd there). */
const q = (a) => (isWindows && /[^\w\-./:=@\\]/.test(a) ? `"${a}"` : a);

function killTree(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  }
}

/** Starts a server we own. `logFile` keeps its chatter out of the checklist. */
function startServer(label, cmd, args, opts = {}) {
  const shell = opts.shell ?? isWindows;
  const child = spawn(cmd, shell ? args.map(q) : args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: { ...process.env, ...opts.env },
    stdio: ["ignore", "pipe", "pipe"],
    shell,
    detached: !isWindows,
  });
  const logPath = join(tmp, `${label}.log`);
  const append = (d) => writeFileSync(logPath, d, { flag: "a" });
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  child.on("exit", (code) => {
    if (!stopping) log(`${label} stopped by itself (exit code ${code}); see ${logPath}`);
  });
  children.push(child);
  return child;
}

/** Runs a step to completion with its output on the terminal; resolves with the exit code. */
function run(cmd, args, opts = {}) {
  const shell = opts.shell ?? isWindows;
  return new Promise((resolve) => {
    const child = spawn(cmd, shell ? args.map(q) : args, {
      cwd: opts.cwd ?? REPO_ROOT,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "inherit", "inherit"],
      shell,
      detached: !isWindows,
    });
    children.push(child);
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
  });
}

async function waitForUrl(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end && !stopping) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function gitStatus() {
  const r = spawnSync("git", ["status", "--porcelain"], { cwd: REPO_ROOT, encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

// ---- teardown ----

function teardown() {
  if (stopping) return;
  stopping = true;
  clearInterval(cronTimer);
  for (const c of children.reverse()) killTree(c);
  rmSync(REHEARSAL_CACHE, { recursive: true, force: true });
  // REHEARSAL_ARTIFACTS (CI): keep the server logs, the smoke report and Playwright's traces.
  if (process.env.REHEARSAL_ARTIFACTS) {
    try {
      cpSync(tmp, process.env.REHEARSAL_ARTIFACTS, {
        recursive: true,
        filter: (src) => !/[\\/](d1|\.dev\.vars)([\\/]|$)/.test(src),
      });
    } catch (e) {
      log(`Couldn't copy the logs to REHEARSAL_ARTIFACTS: ${String(e)}`);
    }
  }
  // wrangler can hold a file for a moment after its process ends.
  for (let i = 0; i < 5; i++) {
    try {
      rmSync(tmp, { recursive: true, force: true });
      break;
    } catch {
      spawnSync(process.execPath, ["-e", "setTimeout(()=>{},400)"]);
    }
  }
}

let interrupted = false;
const onSignal = () => {
  if (interrupted) return;
  interrupted = true;
  log("Stopping (Ctrl+C)...");
  teardown();
  process.exit(130);
};
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
process.on("SIGHUP", onSignal);
process.on("SIGBREAK", onSignal);

// ---- the rehearsal ----

let repoBefore = null;

async function main() {
  repoBefore = gitStatus();
  log(`Mode: ${fork ? `fork of Fuji (${forkUrl})` : "offline (--no-fork)"}. Temp files in ${tmp}`);

  // Packages the Worker and the build import.
  if (
    (await run("pnpm", [
      "--filter",
      "@wealthkart/rules",
      "--filter",
      "@wealthkart/sdk",
      "build",
    ])) !== 0
  ) {
    fail("0", "Build the rules and sdk packages", "pnpm build failed");
  }

  const [anvilPort, indexerPort, webPort] = await findFreePorts(3);
  const rpcUrl = `http://127.0.0.1:${anvilPort}`;
  const indexerUrl = `http://127.0.0.1:${indexerPort}`;
  const webUrl = `http://127.0.0.1:${webPort}`;
  const rpc = makeRpc(rpcUrl);

  // 1. Chain. One-second blocks like Fuji, so the indexer's CONFIRMATIONS = 1 behaves as it will.
  const anvilArgs = [
    "--port",
    String(anvilPort),
    "--chain-id",
    String(CHAIN_ID),
    "--block-time",
    "1",
  ];
  if (fork) anvilArgs.push("--fork-url", forkUrl);
  startServer("anvil", foundryBin("anvil"), anvilArgs, { shell: false });
  try {
    await waitForRpc(rpcUrl, fork ? 120_000 : 30_000);
  } catch (e) {
    fail("2", fork ? "Fork Fuji with anvil" : "Start anvil", String(e));
  }
  const forkBlock = BigInt(await rpc("eth_blockNumber"));
  if (fork) {
    const code = await rpc("eth_getCode", [MULTICALL3_ADDRESS, "latest"]);
    if (!code || code === "0x") fail("2", "Fork has real Fuji state", "no Multicall3 on the fork");
    check(
      "2",
      "Fork has real Fuji state (Multicall3 already deployed)",
      "pass",
      `block ${forkBlock}`,
    );
    // The test wallets are anvil's public accounts; on a real chain anyone can attach code to
    // them (EIP-7702). Clear it so the smoke run tests WealthKart, not a stranger's contract.
    const wallets = Array.from(
      { length: 4 },
      (_, i) => mnemonicToAccount(TEST_MNEMONIC, { addressIndex: i }).address,
    );
    for (const w of wallets) {
      const c = await rpc("eth_getCode", [w, "latest"]);
      if (c && c !== "0x") {
        log(`Test wallet ${w} has code on Fuji; cleared on the fork only.`);
        await rpc("anvil_setCode", [w, "0x"]);
      }
    }
  } else {
    await rpc("anvil_setCode", [MULTICALL3_ADDRESS, MULTICALL3_RUNTIME]);
    // A fresh chain is at block 0, and fromBlock 0 is refused (rightly): start a block later.
    await rpc("anvil_mine", ["0x1"]);
    check(
      "2",
      "Offline chain (--no-fork) with the Multicall3 helper",
      "skip",
      "not real Fuji state",
    );
  }

  // 2. Contracts: the workflow's deploy script, minus --verify (Snowtrace can't see a fork).
  mkdirSync(REHEARSAL_CACHE, { recursive: true });
  const deployCode = await run(process.execPath, [join(CONTRACTS, "scripts", "deploy.mjs")], {
    cwd: CONTRACTS,
    shell: false,
    env: {
      NETWORK: "fuji",
      DEPLOYER_PRIVATE_KEY: ANVIL_KEY,
      FUJI_RPC_URL: rpcUrl,
      DEPLOYMENT_OUT: "cache/rehearsal/43113.json",
      FOUNDRY_BROADCAST: "cache/rehearsal/broadcast",
    },
  });
  if (deployCode !== 0) {
    fail(
      "2",
      "Deploy contracts (scripts/deploy.mjs, the workflow's command)",
      `exit ${deployCode}`,
    );
  }
  check(
    "2",
    "Deploy contracts (scripts/deploy.mjs, the workflow's command, minus --verify)",
    "pass",
  );

  const deploymentFile = join(tmp, "43113.json");
  copyFileSync(join(REHEARSAL_CACHE, "43113.json"), deploymentFile);
  const deployment = JSON.parse(readFileSync(deploymentFile, "utf8"));
  const problems = checkDeployment(deployment, "fuji");
  if (problems.length) fail("2", "Deployment JSON (check-deployment.mjs)", problems.join(" "));
  check(
    "2",
    "Deployment JSON has circleFactory, usdt and fromBlock",
    "pass",
    `factory ${deployment.circleFactory}, usdt ${deployment.usdt}, fromBlock ${deployment.fromBlock}`,
  );

  // Gas and blocks, from forge's own broadcast record.
  const broadcast = JSON.parse(
    readFileSync(
      join(
        REHEARSAL_CACHE,
        "broadcast",
        "DeployFactory.s.sol",
        String(CHAIN_ID),
        "run-latest.json",
      ),
      "utf8",
    ),
  );
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  const gasLimit = BigInt(block.gasLimit);
  const biggest = broadcast.transactions.reduce(
    (m, t) =>
      BigInt(t.transaction.gas) > m.gas
        ? { gas: BigInt(t.transaction.gas), name: t.contractName }
        : m,
    { gas: 0n, name: "" },
  );
  if (biggest.gas > gasLimit) {
    fail(
      "2",
      "Every deploy transaction fits in a block",
      `${biggest.name} sends ${biggest.gas} gas, block limit ${gasLimit}`,
    );
  }
  check(
    "2",
    "Every deploy transaction fits in a block",
    "pass",
    `${broadcast.transactions.length} transactions; biggest ${biggest.name} ${biggest.gas} gas of ${gasLimit}`,
  );
  const firstDeployBlock = broadcast.receipts.reduce(
    (m, r) => (BigInt(r.blockNumber) < m ? BigInt(r.blockNumber) : m),
    BigInt(broadcast.receipts[0].blockNumber),
  );
  if (BigInt(deployment.fromBlock) > firstDeployBlock) {
    fail(
      "2",
      "fromBlock is at or before the deploy",
      `${deployment.fromBlock} > ${firstDeployBlock}`,
    );
  }
  check("2", "fromBlock is at or before the deploy, so the indexer can't miss it", "pass");
  rmSync(REHEARSAL_CACHE, { recursive: true, force: true });

  // 3. Indexer settings: the workflow's check on the real file (must refuse) and a filled copy.
  const checker = join(WORKER, "scripts", "check-deploy-config.mjs");
  const realToml = join(WORKER, "wrangler.toml");
  const realCheck = spawnSync(
    process.execPath,
    [checker, "--network", "fuji", "--config", realToml],
    {
      encoding: "utf8",
    },
  );
  if (realCheck.status === 0) {
    fail(
      "3",
      "Committed wrangler.toml is refused while it has placeholders",
      "the check passed it",
    );
  }
  check("3", "Committed wrangler.toml is refused while it has placeholders", "pass");

  const vapid = await generateVapidKeys();
  check("4", "Fresh VAPID key pair (vapid-keys.mjs)", "pass");
  const filled = fillNetworkSection(readFileSync(realToml, "utf8"), "fuji", {
    databaseId: randomUUID(),
    factory: deployment.circleFactory,
    fromBlock: deployment.fromBlock,
  });
  const tomlPath = join(tmp, "wrangler.toml");
  writeFileSync(
    tomlPath,
    runnableWranglerToml(filled, { workerDir: WORKER, vapidPublicKey: vapid.publicKey }),
  );
  // Stands in for `wrangler secret put VAPID_PRIVATE_KEY`: wrangler dev reads .dev.vars.
  writeFileSync(join(tmp, ".dev.vars"), `VAPID_PRIVATE_KEY=${vapid.privateKey}\n`);
  const filledCheck = spawnSync(
    process.execPath,
    [checker, "--network", "fuji", "--config", tomlPath],
    { encoding: "utf8" },
  );
  if (filledCheck.status !== 0) {
    fail("3", "Filled wrangler.toml passes the workflow's check", filledCheck.stderr.trim());
  }
  check(
    "3",
    "Filled wrangler.toml (factory, fromBlock, D1 id) passes the workflow's check",
    "pass",
  );

  // 5. Indexer: migrations then the Worker, like the workflow but --local.
  const d1 = join(tmp, "d1");
  const wranglerEnv = { WRANGLER_SEND_METRICS: "false", CI: "1" };
  const migrate = await run(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--config",
      tomlPath,
      "--persist-to",
      d1,
    ],
    { cwd: WORKER, env: wranglerEnv },
  );
  if (migrate !== 0) fail("5", "D1 migrations apply", `exit ${migrate}`);
  check("5", "D1 migrations apply (the workflow's command, --local)", "pass");

  startServer(
    "indexer",
    "pnpm",
    [
      "exec",
      "wrangler",
      "dev",
      "--config",
      tomlPath,
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(indexerPort),
      "--persist-to",
      d1,
      // The fork instead of the public RPC; the site's local address instead of pages.dev.
      "--var",
      `RPC_URL:${rpcUrl}`,
      "--var",
      `APP_DOMAINS:127.0.0.1:${webPort},localhost:${webPort}`,
      "--test-scheduled",
      "--show-interactive-dev-session=false",
    ],
    { cwd: WORKER, env: wranglerEnv },
  );
  if (!(await waitForUrl(`${indexerUrl}/v1/health`, 180_000))) {
    fail(
      "5",
      "Indexer Worker starts",
      `no /v1/health within 3 minutes; see ${join(tmp, "indexer.log")}`,
    );
  }
  const health = await (await fetch(`${indexerUrl}/v1/health`)).json();
  if (health.chainId !== CHAIN_ID || health.push !== true) {
    fail("5", "Indexer /v1/health", JSON.stringify(health));
  }
  check("5", "Indexer Worker starts; /v1/health shows chainId 43113 and push on", "pass");

  // Cloudflare runs the cron every minute; wrangler dev only when asked. Ask every 15 s.
  const scheduled = `${indexerUrl}/__scheduled?cron=${encodeURIComponent("* * * * *")}`;
  const cronOk = await fetch(scheduled).then(
    (r) => r.ok,
    () => false,
  );
  if (!cronOk) fail("5", "Indexer cron trigger runs", "/__scheduled failed");
  const afterCron = await (await fetch(`${indexerUrl}/v1/health`)).json();
  if (afterCron.indexedTo === null || BigInt(afterCron.indexedTo) < BigInt(deployment.fromBlock)) {
    fail("5", "Indexer cron catches up from FROM_BLOCK", JSON.stringify(afterCron));
  }
  check("5", "Cron trigger catches up from FROM_BLOCK", "pass", `indexedTo ${afterCron.indexedTo}`);
  cronTimer = setInterval(() => fetch(scheduled).catch(() => {}), 15_000);

  // 6. Web app: the Pages build command with the Pages variables (docs/deploy.md step 6), plus
  // the RPC and factory overrides that point it at the fork.
  const buildEnv = {
    NEXT_PUBLIC_NETWORK: "fuji",
    NEXT_PUBLIC_INDEXER_URL: indexerUrl,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapid.publicKey,
    NEXT_PUBLIC_WC_PROJECT_ID: "rehearsal-dummy-project-id",
    NEXT_PUBLIC_RPC_URL: rpcUrl,
    NEXT_PUBLIC_FACTORY_OVERRIDE: deployment.circleFactory,
  };
  const build = await run("pnpm", ["--filter", "@wealthkart/web", "build"], { env: buildEnv });
  if (build !== 0) fail("6", "Web app builds with the Pages variables", `exit ${build}`);
  if (!existsSync(join(WEB, "out", "index.html"))) {
    fail("6", "Web app builds with the Pages variables", "no apps/web/out/index.html");
  }
  check("6", "Web app builds with the Pages variables (NEXT_PUBLIC_NETWORK=fuji)", "pass");

  startServer("web", process.execPath, [join(WEB, "e2e", "serve.mjs")], {
    shell: false,
    env: { PORT: String(webPort) },
  });
  if (!(await waitForUrl(`${webUrl}/app/`, 30_000)))
    fail("6", "Serve apps/web/out", "not reachable");
  check("6", "Static export served from apps/web/out", "pass", webUrl);

  // 7. Smoke test.
  const report = join(tmp, "smoke.json");
  const smoke = await run(
    "pnpm",
    ["exec", "playwright", "test", "-c", "playwright.rehearsal.config.ts"],
    {
      cwd: WEB,
      env: {
        E2E_ANVIL_PORT: String(anvilPort),
        E2E_WEB_PORT: String(webPort),
        E2E_INDEXER_PORT: String(indexerPort),
        E2E_FACTORY_ADDRESS: deployment.circleFactory,
        REHEARSAL_REPORT: report,
        REHEARSAL_OUTPUT: join(tmp, "playwright"),
      },
    },
  );
  const results = existsSync(report) ? smokeResults(JSON.parse(readFileSync(report, "utf8"))) : [];
  if (!results.length) fail("7", "Smoke test (Playwright)", `exit ${smoke}, no results`);
  for (const r of results) {
    const [id, ...rest] = r.title.split(" ");
    check(`7 ${id}`, rest.join(" "), r.ok ? "pass" : "fail", r.error);
  }
  if (smoke !== 0 && results.every((r) => r.ok)) {
    check("7", "Smoke test run", "fail", `Playwright exited ${smoke}`);
  }
}

function finish() {
  teardown();
  const after = gitStatus();
  if (repoBefore !== null && after !== null) {
    check(
      "-",
      "Repo left as it was (git status unchanged, temp files removed)",
      after === repoBefore && !existsSync(tmp) ? "pass" : "fail",
      after === repoBefore ? undefined : after.trim().split("\n").join(", "),
    );
  }
  check(
    "1",
    "GitHub environment, secrets, Snowtrace verify, Cloudflare login",
    "skip",
    "owner actions, not rehearsable",
  );

  const order = (s) => (s === "-" ? 99 : Number.parseFloat(s));
  const sorted = [...checklist].sort((a, b) => order(a.step) - order(b.step));
  const failed = checklist.filter((c) => c.status === "fail").length;
  const secs = Math.round((Date.now() - started) / 1000);
  console.log(
    [
      "",
      `Fuji rehearsal (${fork ? "fork of Fuji" : "offline, --no-fork"}), steps as in docs/deploy.md:`,
      ...renderChecklist(sorted),
      "",
      failed
        ? `REHEARSAL FAILED: ${failed} check(s) failed in ${secs} s. Fix them before the real deploy.`
        : `REHEARSAL PASSED in ${secs} s. The real deploy should work first time.`,
      "",
    ].join("\n"),
  );
  process.exit(failed ? 1 : 0);
}

main()
  .then(() => finish())
  .catch((e) => {
    if (!(e instanceof StepFailed)) check("?", "Unexpected error", "fail", e?.stack ?? String(e));
    finish();
  });
