/** Types for rehearse-lib.mjs (ADR 0061). */
export interface ChecklistItem {
  step: string;
  label: string;
  status: "pass" | "fail" | "skip" | "todo";
  detail?: string;
}
export function runnableWranglerToml(
  toml: string,
  opts: { workerDir: string; vapidPublicKey: string },
): string;
export function smokeResults(report: unknown): { title: string; ok: boolean; error?: string }[];
export function renderChecklist(items: ChecklistItem[]): string[];
