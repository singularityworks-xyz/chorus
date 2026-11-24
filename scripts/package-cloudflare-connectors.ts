import { constants } from "node:fs";
import { chmod, copyFile, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { verifiedConnectorBinaries } from "../apps/serve/src/hosting/connector-binaries";

const CLOUDFLARE = { ingressProvider: "cloudflare" } as const;

export async function packageCloudflareConnectors(
  source: string,
  destination: string
): Promise<void> {
  const binaries = await verifiedConnectorBinaries(source, CLOUDFLARE);
  if (!("cloudflared" in binaries)) {
    throw new Error("Cloudflare connector bundle is incomplete");
  }

  await mkdir(destination, { mode: 0o755 });
  try {
    const manifest = join(destination, "manifest.json");
    await copyFile(
      join(source, "manifest.json"),
      manifest,
      constants.COPYFILE_EXCL
    );
    await chmod(manifest, 0o644);
    for (const binary of [binaries.caddy, binaries.cloudflared]) {
      const output = join(destination, basename(binary));
      await copyFile(binary, output, constants.COPYFILE_EXCL);
      await chmod(output, 0o755);
    }
    await verifiedConnectorBinaries(destination, CLOUDFLARE);
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

if (import.meta.main) {
  const [source, destination, ...rest] = Bun.argv.slice(2);
  if (!(source && destination) || rest.length > 0) {
    process.stderr.write(
      "Usage: bun scripts/package-cloudflare-connectors.ts REVIEWED_SOURCE NEW_DESTINATION\n"
    );
    process.exitCode = 1;
  } else {
    try {
      await packageCloudflareConnectors(source, destination);
      process.stdout.write("Cloudflare connector bundle verified.\n");
    } catch {
      process.stderr.write(
        "Could not package the reviewed Cloudflare connectors. Check the manifest, binaries, and output path.\n"
      );
      process.exitCode = 1;
    }
  }
}
