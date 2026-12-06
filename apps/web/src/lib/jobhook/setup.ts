// Progress for the hire dialog's "Setting up your executor" step. The spawn request
// reports no steps, so the bar and the step line are estimates from elapsed time:
// the bar eases toward SETUP_CAP and only reaches 100% when the agent answers.

/** The bar never passes this while the request is still running. */
export const SETUP_CAP = 92;
/** After this many seconds the dialog says it's still working. */
export const SETUP_SLOW_AFTER = 45;

/** Percent filled after `seconds` of waiting (0 → 0, then easing toward SETUP_CAP). */
export function setupPercent(seconds: number): number {
  if (!(seconds > 0)) return 0;
  return Math.round(SETUP_CAP * (1 - Math.exp(-seconds / 16)));
}

/** The step line under the group box title, by elapsed time. */
export function setupPhase(seller: string, seconds: number): string {
  if (seconds < 3) return `Checking ${seller} on chain…`;
  if (seconds < 20) return `${seller} is registering your executor’s name…`;
  return "Waiting for the name to confirm (a few blocks)…";
}

/** "0:04", "1:32". */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
