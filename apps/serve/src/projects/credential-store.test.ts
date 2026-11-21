import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  OpenCodeCredentialStore,
  type OpenCodeCredentialStoreError,
} from "./credential-store";

async function clean(root: string) {
  const target = resolve(root);
  if (!target.startsWith(`${resolve(tmpdir())}${sep}`)) {
    throw new Error("refusing non-temporary cleanup");
  }
  await rm(target, { recursive: true, force: true });
}

test("missing OpenCode auth data is an empty credential list", async () => {
  const root = await mkdtemp(join(tmpdir(), "chorus-credential-store-"));
  try {
    const store = new OpenCodeCredentialStore(join(root, "auth.json"));
    await expect(store.listCredentials()).resolves.toEqual({ credentials: [] });
    await expect(store.readApiKey("openai")).resolves.toBeNull();
  } finally {
    await clean(root);
  }
});

test("reveals only a saved API credential and keeps summaries key-free", async () => {
  const root = await mkdtemp(join(tmpdir(), "chorus-credential-store-"));
  const path = join(root, "auth.json");
  try {
    await writeFile(
      path,
      JSON.stringify({
        openai: { type: "api", key: "saved-api-key" },
        anthropic: {
          type: "oauth",
          key: "oauth-key",
          refresh: "refresh-token",
        },
        custom: { type: "wellknown", key: "wellknown-key" },
        "missing-key": { type: "api" },
      })
    );
    const store = new OpenCodeCredentialStore(path);

    await expect(store.readApiKey("openai")).resolves.toBe("saved-api-key");
    for (const providerID of ["anthropic", "custom", "missing-key", "other"]) {
      await expect(store.readApiKey(providerID)).resolves.toBeNull();
    }
    await expect(store.listCredentials()).resolves.toEqual({
      credentials: [
        { id: "anthropic", type: "oauth" },
        { id: "custom", type: "wellknown" },
        { id: "missing-key", type: "api" },
        { id: "openai", type: "api" },
      ],
    });
  } finally {
    await clean(root);
  }
});

test("invalid auth data is reported instead of appearing as no credentials", async () => {
  const root = await mkdtemp(join(tmpdir(), "chorus-credential-store-"));
  try {
    await writeFile(join(root, "auth.json"), "{", "utf8");
    const store = new OpenCodeCredentialStore(join(root, "auth.json"));

    await expect(store.listCredentials()).rejects.toMatchObject({
      code: "credentials_invalid",
      name: "OpenCodeCredentialStoreError",
    } satisfies Partial<OpenCodeCredentialStoreError>);
  } finally {
    await clean(root);
  }
});

test("auth filesystem failures are reported separately from a missing file", async () => {
  const root = await mkdtemp(join(tmpdir(), "chorus-credential-store-"));
  try {
    await mkdir(join(root, "auth.json"));
    const store = new OpenCodeCredentialStore(join(root, "auth.json"));

    await expect(store.listCredentials()).rejects.toMatchObject({
      code: "credentials_read_failed",
    });
  } finally {
    await clean(root);
  }
});
