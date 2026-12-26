import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageCloudflareConnectors } from "./package-cloudflare-connectors";

test("packages only verified connectors and leaves existing destinations intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "chorus-connectors-"));
  try {
    const source = join(root, "source");
    const destination = join(root, "bundle");
    const rejected = join(root, "rejected");
    const bytes = "fixture contents";
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const suffix = process.platform === "win32" ? ".exe" : "";
    const names = [`caddy${suffix}`, `cloudflared${suffix}`, "manifest.json"];
    await mkdir(source);
    await Promise.all([
      ...names.slice(0, 2).map((name) => writeFile(join(source, name), bytes)),
      writeFile(join(source, "extra.txt"), "do not ship"),
      writeFile(
        join(source, "manifest.json"),
        JSON.stringify({
          arch: process.arch,
          caddy: { sha256, version: "2.11.7" },
          cloudflared: { sha256, version: "2025.4.0" },
          platform: process.platform,
        })
      ),
    ]);
    await packageCloudflareConnectors(source, destination);
    expect((await readdir(destination)).sort()).toEqual(names.sort());
    await expect(
      packageCloudflareConnectors(source, destination)
    ).rejects.toThrow();
    expect(
      await Bun.file(join(destination, `cloudflared${suffix}`)).text()
    ).toBe(bytes);
    await writeFile(join(source, `cloudflared${suffix}`), "tampered");
    await expect(
      packageCloudflareConnectors(source, rejected)
    ).rejects.toThrow();
    expect((await readdir(root)).sort()).toEqual(["bundle", "source"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
