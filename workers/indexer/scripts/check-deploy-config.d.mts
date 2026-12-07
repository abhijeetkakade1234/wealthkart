/** Types for check-deploy-config.mjs (ADR 0061). */
export function networkSection(toml: string, network: "fuji" | "mainnet"): string;
export function checkDeployConfig(toml: string, network: string): string[];
export function fillNetworkSection(
  toml: string,
  network: "fuji" | "mainnet",
  values: { databaseId: string; factory: string; fromBlock: number | bigint | string },
): string;
