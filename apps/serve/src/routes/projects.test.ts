import { describe, expect, mock, test } from "bun:test";
import {
  LOCAL_PROVIDER_ORIGIN_HEADER,
  type OpencodeProviderOauthCompleteInput,
  type OpencodeProviderOauthStartInput,
} from "@chorus/contracts";
import { Elysia } from "elysia";
import type { ProviderService } from "../projects/providers/service";
import type { ProjectService } from "../projects/service";
import { createProjectRoutes } from "./projects";
import { createProviderRoutes } from "./providers";

function makeProjectService() {
  return {
    configureCustomProvider: mock(async () => ({
      kind: "configured" as const,
      payload: { configured: true as const, providerIDs: ["example"] },
    })),
    configureProvider: mock(async () => true),
    configureProviderApiKey: mock(async () => ({
      kind: "configured" as const,
      payload: { configured: true, providerIDs: ["anthropic"] },
    })),
    readProviderApiKey: mock(async (providerID: string) => ({
      providerID,
      key: "saved-key",
    })),
    listConfiguredProviders: mock(async () => ({
      providerIDs: ["openrouter"],
    })),
    listCredentials: mock(async () => ({
      credentials: [
        {
          id: "openrouter",
          type: "api" as const,
        },
      ],
    })),
    listProvidersForDirectory: mock(async () => ({
      providers: [
        {
          connected: true,
          id: "anthropic",
          modelCount: 1,
          name: "Anthropic",
          supportsApi: true,
          supportsApiKeySetup: true,
          supportsOauth: false,
        },
      ],
    })),
    listProviders: mock(async () => ({
      providers: [
        {
          connected: true,
          id: "anthropic",
          modelCount: 1,
          name: "Anthropic",
          supportsApi: true,
          supportsApiKeySetup: true,
          supportsOauth: false,
        },
      ],
    })),
    listModelsForDirectory: mock(async () => ({
      defaultModel: {
        providerID: "anthropic",
        modelID: "claude-sonnet-4-5",
      },
      models: [
        {
          attachment: true,
          connected: true,
          modelID: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          providerID: "anthropic",
          providerName: "Anthropic",
          reasoning: true,
          releaseDate: "2025-01-01",
          temperature: true,
          toolCall: true,
        },
      ],
    })),
    listModels: mock(async () => ({
      defaultModel: {
        providerID: "anthropic",
        modelID: "claude-sonnet-4-5",
      },
      models: [
        {
          attachment: true,
          connected: true,
          modelID: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          providerID: "anthropic",
          providerName: "Anthropic",
          reasoning: true,
          releaseDate: "2025-01-01",
          temperature: true,
          toolCall: true,
        },
      ],
    })),
    listProjects: mock(async () => ({
      projects: [
        {
          directory: "/tmp/repo",
          worktree: "/tmp/repo",
          projectId: "proj-1",
          projectName: "repo",
          sandboxes: [],
        },
      ],
    })),
    launchAuthLogin: mock(async () => true),
    oauth: {
      complete: mock((_input: OpencodeProviderOauthCompleteInput) => ({
        kind: "pending" as const,
      })),
      listMethods: mock(async (_providerID: string) => ({
        methods: [{ label: "Sign in with OpenAI", method: 1 }],
      })),
      start: mock(async (_input: OpencodeProviderOauthStartInput) => ({
        kind: "started" as const,
        payload: {
          attemptID: "2f24433a-31f6-400a-b7c3-64920902921b",
          authorization: {
            instructions: "Complete authorization",
            method: "auto" as const,
            url: "https://example.test/oauth",
          },
        },
      })),
    },
    openModels: mock(async () => true),
    openFolder: mock(async () => ({
      title: "repo",
      repo: {
        directory: "/tmp/repo",
        worktree: "/tmp/repo",
        projectId: "proj-1",
        projectName: "repo",
        branch: "main",
        sandboxes: [],
      },
    })),
    runConnect: mock(async () => true),
  } satisfies Pick<ProjectService, "listProjects" | "openFolder"> &
    Pick<
      ProviderService,
      | "configureCustomProvider"
      | "configureProvider"
      | "configureProviderApiKey"
      | "launchAuthLogin"
      | "listConfiguredProviders"
      | "listCredentials"
      | "listModels"
      | "listModelsForDirectory"
      | "listProviders"
      | "listProvidersForDirectory"
      | "openModels"
      | "readProviderApiKey"
      | "runConnect"
    > & { oauth: Parameters<typeof createProviderRoutes>[0]["oauth"] };
}

function makeApp(
  service: ReturnType<typeof makeProjectService>,
  isProduction = false
) {
  return new Elysia()
    .use(createProjectRoutes(service, isProduction))
    .use(createProviderRoutes(service));
}

describe("project and provider routes", () => {
  test("lists provider status", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/providers")
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      providers: [
        {
          connected: true,
          id: "anthropic",
          modelCount: 1,
          name: "Anthropic",
          supportsApi: true,
          supportsApiKeySetup: true,
          supportsOauth: false,
        },
      ],
    });
  });

  test("secret routes require a verified local proxy request and disable caching", async () => {
    const service = makeProjectService();
    const app = makeApp(service).listen({ hostname: "127.0.0.1", port: 0 });
    try {
      const target = app.server?.url;
      if (!target) {
        throw new Error("Missing test server URL");
      }
      const localHeaders = {
        "content-type": "application/json",
        [LOCAL_PROVIDER_ORIGIN_HEADER]: "http://127.0.0.1:3000",
      };
      const request = (
        path: string,
        headers: Record<string, string>,
        body: string
      ) => fetch(new URL(path, target), { body, headers, method: "POST" });
      const revealPath = "/opencode/provider-api-key";
      const configurePath = "/opencode/configure-provider-api-key";
      const providerBody = JSON.stringify({ providerID: "anthropic" });

      for (const headers of [
        { "content-type": "application/json" },
        {
          ...localHeaders,
          [LOCAL_PROVIDER_ORIGIN_HEADER]: "https://remote.example",
        },
        { ...localHeaders, origin: "http://127.0.0.1:3000" },
      ]) {
        const denied = await request(revealPath, headers, providerBody);
        expect(denied.status).toBe(403);
        expect(denied.headers.get("cache-control")).toBe("no-store");
      }
      expect(service.readProviderApiKey).not.toHaveBeenCalled();

      const revealed = await request(revealPath, localHeaders, providerBody);
      expect(revealed.status).toBe(200);
      expect(revealed.headers.get("cache-control")).toBe("no-store");
      await expect(revealed.json()).resolves.toEqual({
        providerID: "anthropic",
        key: "saved-key",
      });

      const invalid = await request(
        configurePath,
        localHeaders,
        '{"key":"secret-sample"}'
      );
      expect(invalid.status).toBe(400);
      await expect(invalid.json()).resolves.toEqual({
        code: "invalid_request",
      });
      expect(service.configureProviderApiKey).not.toHaveBeenCalled();

      const configured = await request(
        configurePath,
        localHeaders,
        JSON.stringify({ providerID: "anthropic", key: " sample " })
      );
      expect(configured.status).toBe(200);
      expect(configured.headers.get("cache-control")).toBe("no-store");
      await expect(configured.json()).resolves.toEqual({
        configured: true,
        providerIDs: ["anthropic"],
      });
      expect(service.configureProviderApiKey).toHaveBeenCalledWith({
        providerID: "anthropic",
        key: "sample",
      });
    } finally {
      await app.stop();
    }
  });

  test("OAuth methods, start, and complete require the local proxy", async () => {
    const service = makeProjectService();
    const app = makeApp(service).listen({ hostname: "127.0.0.1", port: 0 });
    try {
      const target = app.server?.url;
      if (!target) {
        throw new Error("Missing test server URL");
      }
      const attemptID = "2f24433a-31f6-400a-b7c3-64920902921b";
      const actions = [
        ["methods", { providerID: "openai" }],
        ["start", { method: 1, providerID: "openai" }],
        ["complete", { attemptID }],
      ] as const;
      for (const [action, input] of actions) {
        const url = new URL(`/opencode/provider-oauth-${action}`, target);
        const request = (origin: string) =>
          fetch(url, {
            body: JSON.stringify(input),
            headers: {
              "content-type": "application/json",
              [LOCAL_PROVIDER_ORIGIN_HEADER]: origin,
            },
            method: "POST",
          });
        const denied = await request("https://remote.example");
        expect(denied.status).toBe(403);
        expect(denied.headers.get("cache-control")).toBe("no-store");

        const allowed = await request("http://127.0.0.1:3000");
        expect(allowed.status).toBe(200);
        expect(allowed.headers.get("cache-control")).toBe("no-store");
      }
      expect(service.oauth.listMethods.mock.calls).toEqual([["openai"]]);
      expect(service.oauth.start.mock.calls).toEqual([
        [{ method: 1, providerID: "openai" }],
      ]);
      expect(service.oauth.complete.mock.calls).toEqual([[{ attemptID }]]);
    } finally {
      await app.stop();
    }
  });

  test("configures the global provider without a board directory", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/opencode/configure-provider", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providerID: "openrouter" }),
      })
    );

    expect(response.status).toBe(200);
    expect(projectService.configureProvider).toHaveBeenCalledWith({
      directory: undefined,
      providerID: "openrouter",
    });
  });

  test("opens host-wide model and auth actions without a board directory", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const modelResponse = await app.handle(
      new Request("http://localhost/opencode/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    const authResponse = await app.handle(
      new Request("http://localhost/opencode/auth-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );

    expect(modelResponse.status).toBe(200);
    expect(authResponse.status).toBe(200);
    expect(projectService.openModels).toHaveBeenCalledWith(undefined);
    expect(projectService.launchAuthLogin).toHaveBeenCalledWith(undefined);
  });

  test("lists stored auth credentials", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/opencode/auth-credentials")
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      credentials: [
        {
          id: "openrouter",
          type: "api",
        },
      ],
    });
  });

  test("lists provider status for a specific directory", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/providers?directory=/tmp/repo")
    );

    expect(response.status).toBe(200);
    expect(projectService.listProvidersForDirectory).toHaveBeenCalledWith(
      "/tmp/repo"
    );
  });

  test("lists available models", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(new Request("http://localhost/models"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      defaultModel: {
        providerID: "anthropic",
        modelID: "claude-sonnet-4-5",
      },
      models: [
        {
          attachment: true,
          connected: true,
          modelID: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          providerID: "anthropic",
          providerName: "Anthropic",
          reasoning: true,
          releaseDate: "2025-01-01",
          temperature: true,
          toolCall: true,
        },
      ],
    });
  });

  test("lists available models for a specific directory", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/models?directory=/tmp/repo")
    );

    expect(response.status).toBe(200);
    expect(projectService.listModelsForDirectory).toHaveBeenCalledWith(
      "/tmp/repo"
    );
  });

  test("lists known projects", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(new Request("http://localhost/projects"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      projects: [
        {
          directory: "/tmp/repo",
          worktree: "/tmp/repo",
          projectId: "proj-1",
          projectName: "repo",
          sandboxes: [],
        },
      ],
    });
  });

  test("opens a folder and returns a board seed", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/projects/open-folder", {
        method: "POST",
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      title: "repo",
      repo: {
        directory: "/tmp/repo",
        worktree: "/tmp/repo",
        projectId: "proj-1",
        projectName: "repo",
        branch: "main",
        sandboxes: [],
      },
    });
  });

  test("disables the host folder picker in production", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService, true);

    const response = await app.handle(
      new Request("http://localhost/projects/open-folder", { method: "POST" })
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      code: "host_folder_picker_disabled",
      message:
        "Configure CHORUS_REPOSITORY_ROOTS to add repositories on this server",
    });
    expect(projectService.openFolder).not.toHaveBeenCalled();
  });

  test("opens the OpenCode model dialog", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/opencode/models", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          directory: "/tmp/repo",
        }),
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      opened: true,
    });
    expect(projectService.openModels).toHaveBeenCalledWith("/tmp/repo");
  });

  test("runs the OpenCode connect flow", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/opencode/connect", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          directory: "/tmp/repo",
        }),
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      opened: true,
    });
    expect(projectService.runConnect).toHaveBeenCalledWith("/tmp/repo");
  });

  test("configures a provider for chorus", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/opencode/configure-provider", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          directory: "/tmp/repo",
          providerID: "openrouter",
        }),
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      configured: true,
      providerIDs: ["openrouter"],
    });
    expect(projectService.configureProvider).toHaveBeenCalledWith({
      directory: "/tmp/repo",
      providerID: "openrouter",
    });
  });

  test("launches auth login in a terminal", async () => {
    const projectService = makeProjectService();
    const app = makeApp(projectService);

    const response = await app.handle(
      new Request("http://localhost/opencode/auth-login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          directory: "/tmp/repo",
        }),
      })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      launched: true,
    });
    expect(projectService.launchAuthLogin).toHaveBeenCalledWith("/tmp/repo");
  });
});
