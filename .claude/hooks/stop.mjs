// @ts-check
// Stop hook: when Claude is about to finish a turn and the working tree has
// code changes, run `npm run typecheck`, `lint` and `test` (the CI checks that
// are fast enough for every turn; format is PostToolUse's job, build and e2e
// are left to CI). If any fail, block the stop with their output so Claude
// keeps working. It fails open, like format.mjs: any error, timeout or odd
// input exits 0 with no output, because CI is the gate. It never blocks twice
// in a row: `stop_hook_active` means a previous Stop block is still being
// handled, so a check that stays red (for example a test written first on
// purpose, CLAUDE.md › Working Rules) cannot loop. Why and what it misses:
// docs/decisions.md › Stop hook. Tests: stop.test.ts next to this file.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

// Code that the three checks cover. Docs-only or Claude-outputs changes skip.
const RELEVANT =
  /^(?:(?:src|e2e|prisma|\.claude\/hooks)\/|(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|(?:eslint|next|vitest|playwright)\.config\.\w+|prisma7\.config\.ts)$)/;
const CHECKS = ["typecheck", "lint", "test"];
// Under the 120s hook timeout in settings.json.
const BUDGET_MS = 110_000;
const MAX_LINES = 40;

try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const env = process.env.CLAUDE_PROJECT_DIR;
  if (env && input?.stop_hook_active !== true) {
    const root = path.resolve(env);
    const status = spawnSync(
      "git",
      ["status", "--porcelain", "--untracked-files=all"],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 5000,
      },
    );
    const changed =
      status.status === 0 &&
      status.stdout
        .split("\n")
        .some((line) => RELEVANT.test(line.slice(3).replace(/^.* -> /, "")));
    if (changed) {
      const deadline = Date.now() + BUDGET_MS;
      /** @type {string[]} */
      const failures = [];
      for (const name of CHECKS) {
        const left = deadline - Date.now();
        if (left <= 0) break;
        const run = spawnSync("npm", ["run", name, "--silent"], {
          cwd: root,
          encoding: "utf8",
          timeout: left,
          maxBuffer: 10 * 1024 * 1024,
        });
        // run.error: npm missing or timed out. Not the code's fault: skip.
        if (!run.error && run.status !== 0) {
          const tail = `${run.stdout ?? ""}${run.stderr ?? ""}`
            .trimEnd()
            .split("\n")
            .slice(-MAX_LINES)
            .join("\n");
          failures.push(`npm run ${name} failed:\n${tail}`);
        }
      }
      if (failures.length > 0) {
        process.stdout.write(
          JSON.stringify({
            decision: "block",
            reason: `${failures.join("\n\n")}\n\nFix the root cause (do not weaken a test to make it pass), then finish.`,
          }),
        );
      }
    }
  }
} catch {
  // Fail open on purpose: bad input or a broken environment never blocks.
}
process.exit(0);
