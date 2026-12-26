import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, sep } from "node:path";

const root = realpathSync(process.argv[2]);
const sensitive =
  /^(?:\.env(?:\..*)?|\.npmrc|\.git|.*\.(?:pem|key|sqlite|db)|chorus\.token)$/i;
for (const file of readdirSync(root, {
  recursive: true,
  withFileTypes: true,
})) {
  if (sensitive.test(file.name)) {
    throw new Error("Private file in host package");
  }
  const path = join(file.parentPath, file.name);
  if (
    file.isSymbolicLink() &&
    (isAbsolute(readlinkSync(path)) ||
      !realpathSync(path).startsWith(root + sep))
  ) {
    throw new Error(`Non-portable dependency: ${path}`);
  }
}
const engine = join(root, "serve/node_modules/opencode-ai");
const { version } = JSON.parse(
  readFileSync(join(engine, "package.json"), "utf8")
);
const home = mkdtempSync(join(tmpdir(), "chorus-version-"));
try {
  const actual = execFileSync(join(engine, "bin/opencode.exe"), ["--version"], {
    encoding: "utf8",
    env: { HOME: home, OPENCODE_DISABLE_AUTOUPDATE: "true" },
  }).trim();
  if (actual !== version) {
    throw new Error("OpenCode version mismatch");
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
for (const binary of [
  "bin/bun",
  "bin/node",
  "serve/node_modules/opencode-ai/bin/opencode.exe",
  "connectors/caddy",
  "connectors/cloudflared",
]) {
  const libraries = execFileSync("/usr/bin/otool", ["-L", join(root, binary)], {
    encoding: "utf8",
  });
  if (
    libraries.includes("/opt/homebrew/") ||
    libraries.includes("/usr/local/")
  ) {
    throw new Error(`Non-portable runtime: ${binary}`);
  }
}
