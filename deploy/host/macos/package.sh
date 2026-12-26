#!/bin/bash
# Run from a clean production build on a matching Mac.
set -euo pipefail
if [[ $# != 5 || $(uname -s) != Darwin ]]; then
  echo "Usage: $0 NODE_DISTRIBUTION REVIEWED_CONNECTORS OPERATOR_JSON NEW_OUTPUT_DIR 'Developer ID Installer: ...'|--unsigned-test" >&2
  exit 2
fi
node_dist=$(cd "$1" && pwd -P)
connectors=$(cd "$2" && pwd -P)
operator=$(realpath "$3")
mkdir "$4"
output=$(cd "$4" && pwd -P)
identity=$5
cd "$(dirname "$0")/../../.."
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
location="/Library/Application Support/Chorus Host"
name="Chorus-$(uname -m)"
set --
case "$identity" in
  --unsigned-test) name="$name-unsigned-test" ;;
  "Developer ID Installer: "?*) set -- --sign "$identity" ;;
  *) echo "A Developer ID Installer identity is required" >&2; exit 2 ;;
esac

mkdir -p "$stage/bin" "$stage/serve/node_modules/opencode-ai/bin"
cp -L "$(command -v bun)" "$stage/bin/bun"
cp "$node_dist/bin/node" "$stage/bin/node"
cp "$node_dist/LICENSE" "$stage/node-LICENSE"
cp deploy/host/macos/{Chorus.command,start.mjs} "$stage/"
mkdir -p "$stage/serve/node_modules/@opencode-ai/sdk"
cp packages/opencode-adapter/node_modules/@opencode-ai/sdk/package.json "$stage/serve/node_modules/@opencode-ai/sdk/"
engine=apps/serve/node_modules/opencode-ai
cp "$engine"/{LICENSE,package.json} "$stage/serve/node_modules/opencode-ai/"
cp "$engine/bin/opencode.exe" "$stage/serve/node_modules/opencode-ai/bin/"
bun build apps/serve/src/index.ts --target bun --external opencode-ai --outfile "$stage/serve/index.mjs"
cp -R apps/web/.next/standalone "$stage/web"
test -d "$stage/web/apps/web/.next/static"
test -f "$stage/web/apps/web/server.js"
bun scripts/package-cloudflare-connectors.ts "$connectors" "$stage/connectors"
bun -e '
  import {relayOperatorConfigSchema} from "./packages/contracts/src";
  const [file, directory, stage] = Bun.argv.slice(1);
  const operator = relayOperatorConfigSchema.parse(await Bun.file(file).json());
  await Bun.write(stage+"/installation.json", JSON.stringify({
    operator, binaryDirectory:directory+"/connectors", ingressProvider:"cloudflare"
  }));
' "$operator" "$location" "$stage"
"$stage/bin/node" deploy/host/macos/verify-payload.mjs "$stage"
chmod -R go-w "$stage"
chmod 755 "$stage"
version=$(bun -p 'require("./package.json").version')
pkg="$output/$name.pkg"
pkgbuild --root "$stage" --install-location "$location" --ownership recommended \
  --identifier dev.chorus.host --version "$version" "$@" "$pkg"
if [[ $identity != --unsigned-test ]]; then
  pkgutil --check-signature "$pkg"
fi
cd "$output"
shasum -a 256 "$name.pkg" > "$name.pkg.sha256"
