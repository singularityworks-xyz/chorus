import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("version state belongs to the checkout even when .git is a file", async () => {
  const root = mkdtempSync(join(tmpdir(), "chorus-version-"));
  const checkout = join(root, "checkout");
  const metadata = join(root, "metadata");
  try {
    const init = Bun.spawnSync(
      ["git", "init", "--separate-git-dir", metadata, checkout],
      {
        cwd: root,
      }
    );
    expect(init.exitCode).toBe(0);
    const scripts = join(checkout, "scripts/version");
    mkdirSync(scripts, { recursive: true });
    copyFileSync(
      join(import.meta.dir, "autobump.ts"),
      join(scripts, "autobump.ts")
    );
    await Bun.write(
      join(checkout, "package.json"),
      JSON.stringify({ version: "1.0.0" })
    );
    const run = Bun.spawnSync(
      [process.execPath, "scripts/version/autobump.ts"],
      {
        cwd: checkout,
      }
    );
    expect(run.stderr.toString()).toBe("");
    expect(run.exitCode).toBe(0);
    expect(
      await Bun.file(join(metadata, "chorus-autobump-state.json")).json()
    ).toEqual({
      head: "NO_HEAD",
      rootVersion: "1.0.1",
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
