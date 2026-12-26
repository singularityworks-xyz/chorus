import { z } from "zod";

const envelopeSchema = z.object({
  result: z.unknown(),
  success: z.boolean(),
});

const tunnelSchema = z.object({
  id: z.uuid(),
  name: z.string(),
});

const dnsRecordSchema = z.object({
  comment: z.string().nullish(),
  content: z.string(),
  id: z.string().min(1),
  name: z.string(),
  proxied: z.boolean().optional(),
  type: z.string(),
});

const uuidSchema = z.uuid();

export type CloudflareProviderErrorCode =
  | "unavailable"
  | "rejected"
  | "conflict"
  | "invalid_response";

export class CloudflareProviderError extends Error {
  readonly code: CloudflareProviderErrorCode;

  constructor(code: CloudflareProviderErrorCode) {
    super(code);
    this.name = "CloudflareProviderError";
    this.code = code;
  }
}

interface CloudflareProviderOptions {
  accountId: string;
  apiToken: string;
  beforeRequest?: () => Promise<void>;
  fetcher?: CloudflareFetch;
  hostsDomain: string;
  zoneDomain: string;
  zoneId: string;
}

type CloudflareFetch = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export interface ManagedTunnel {
  hostId: string;
  hostname: string;
  tunnelId: string;
  tunnelToken: string;
}

export interface RelayCloudflareProvisioner {
  provision(input: {
    hostId: string;
    hostname: string;
    originPort: number;
  }): Promise<ManagedTunnel>;
  remove(hostId: string, hostname: string): Promise<void>;
}

const API_ORIGIN = "https://api.cloudflare.com/client/v4";
const RETRY_LIMIT = 3;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function retryDelay(response: Response, attempt: number): number {
  const value = response.headers.get("retry-after");
  const seconds = value ? Number(value) : Number.NaN;
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 15_000);
  }
  return Math.min(250 * 2 ** attempt, 2000) + Math.floor(Math.random() * 100);
}

function requireResult<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new CloudflareProviderError("invalid_response");
  }
  return parsed.data;
}

export class CloudflareTunnelProvider {
  readonly #accountId: string;
  readonly #apiToken: string;
  readonly #beforeRequest: (() => Promise<void>) | undefined;
  readonly #fetch: CloudflareFetch;
  readonly #hostsDomain: string;
  readonly #zoneDomain: string;
  readonly #zoneId: string;

  constructor(options: CloudflareProviderOptions) {
    this.#accountId = options.accountId;
    this.#apiToken = options.apiToken;
    this.#beforeRequest = options.beforeRequest;
    this.#fetch = options.fetcher ?? fetch;
    this.#hostsDomain = options.hostsDomain;
    this.#zoneDomain = options.zoneDomain;
    this.#zoneId = options.zoneId;
    if (
      this.#hostsDomain !== this.#zoneDomain &&
      !this.#hostsDomain.endsWith(`.${this.#zoneDomain}`)
    ) {
      throw new Error("Cloudflare zone does not cover the host domain");
    }
  }

  async provision(input: {
    hostId: string;
    hostname: string;
    originPort: number;
  }): Promise<ManagedTunnel> {
    const hostId = uuidSchema.parse(input.hostId);
    const expectedHostname = `h-${hostId.replaceAll("-", "")}.${this.#hostsDomain}`;
    if (
      input.hostname !== expectedHostname ||
      !Number.isInteger(input.originPort) ||
      input.originPort < 1 ||
      input.originPort > 65_535
    ) {
      throw new CloudflareProviderError("conflict");
    }

    const name = this.#tunnelName(hostId);
    const tunnel = await this.#ensureTunnel(name);
    await this.#configureTunnel(tunnel.id, input.hostname, input.originPort);
    await this.#ensureDnsRecord(hostId, input.hostname, tunnel.id);
    const token = await this.#request(
      `/accounts/${encodeURIComponent(this.#accountId)}/cfd_tunnel/${encodeURIComponent(tunnel.id)}/token`,
      { method: "GET" },
      z.string().min(1).max(4096)
    );

    return {
      hostname: input.hostname,
      hostId,
      tunnelId: tunnel.id,
      tunnelToken: token,
    };
  }

  async remove(hostId: string, hostname: string): Promise<void> {
    const parsedHostId = uuidSchema.parse(hostId);
    const expectedHostname = `h-${parsedHostId.replaceAll("-", "")}.${this.#hostsDomain}`;
    if (hostname !== expectedHostname) {
      throw new CloudflareProviderError("conflict");
    }

    const tunnel = await this.#findTunnel(this.#tunnelName(parsedHostId));
    const tunnelPath = tunnel
      ? `/accounts/${encodeURIComponent(this.#accountId)}/cfd_tunnel/${encodeURIComponent(tunnel.id)}`
      : null;
    if (tunnelPath) {
      await this.#request(
        `${tunnelPath}/configurations`,
        {
          method: "PUT",
          body: JSON.stringify({
            config: { ingress: [{ service: "http_status:404" }] },
          }),
        },
        z.unknown()
      );
      await this.#request(
        `${tunnelPath}/connections`,
        { method: "DELETE" },
        z.unknown()
      );
    }
    const records = await this.#dnsRecords(hostname);
    for (const record of records) {
      if (record.comment !== this.#dnsComment(parsedHostId)) {
        continue;
      }
      if (
        record.type !== "CNAME" ||
        !record.content.endsWith(".cfargotunnel.com") ||
        (tunnel && record.content !== `${tunnel.id}.cfargotunnel.com`)
      ) {
        throw new CloudflareProviderError("conflict");
      }
      await this.#request(
        `/zones/${encodeURIComponent(this.#zoneId)}/dns_records/${encodeURIComponent(record.id)}`,
        { method: "DELETE" },
        z.unknown()
      );
    }
    if (tunnelPath) {
      await this.#request(tunnelPath, { method: "DELETE" }, z.unknown());
    }
  }

  async #ensureTunnel(name: string) {
    const existing = await this.#findTunnel(name);
    if (existing) {
      return existing;
    }
    const path = `/accounts/${encodeURIComponent(this.#accountId)}/cfd_tunnel`;
    try {
      await this.#request(
        path,
        {
          method: "POST",
          body: JSON.stringify({ name, config_src: "cloudflare" }),
        },
        z.unknown()
      );
    } catch (error) {
      const recovered = await this.#findTunnel(name).catch(() => null);
      if (recovered) {
        return recovered;
      }
      throw error;
    }
    const created = await this.#findTunnel(name);
    if (!created) {
      throw new CloudflareProviderError("unavailable");
    }
    return created;
  }

  async #findTunnel(name: string) {
    const query = new URLSearchParams({
      is_deleted: "false",
      name,
      page: "1",
      per_page: "1000",
    });
    const path = `/accounts/${encodeURIComponent(this.#accountId)}/cfd_tunnel?${query.toString()}`;
    const result = await this.#request(
      path,
      { method: "GET" },
      z.array(z.unknown()).max(1000)
    );
    if (result.length >= 1000) {
      throw new CloudflareProviderError("conflict");
    }
    const matches = result.flatMap((item) => {
      const parsed = tunnelSchema.safeParse(item);
      return parsed.success && parsed.data.name === name ? [parsed.data] : [];
    });
    if (matches.length > 1) {
      throw new CloudflareProviderError("conflict");
    }
    return matches[0] ?? null;
  }

  async #configureTunnel(
    tunnelId: string,
    hostname: string,
    originPort: number
  ): Promise<void> {
    await this.#request(
      `/accounts/${encodeURIComponent(this.#accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}/configurations`,
      {
        method: "PUT",
        body: JSON.stringify({
          config: {
            ingress: [
              {
                hostname,
                originRequest: { httpHostHeader: hostname },
                service: `http://127.0.0.1:${String(originPort)}`,
              },
              { service: "http_status:404" },
            ],
          },
        }),
      },
      z.unknown()
    );
  }

  async #ensureDnsRecord(
    hostId: string,
    hostname: string,
    tunnelId: string
  ): Promise<void> {
    const records = await this.#dnsRecords(hostname);
    if (records.length > 0) {
      const [record] = records;
      if (
        records.length !== 1 ||
        record?.comment !== this.#dnsComment(hostId) ||
        record.type !== "CNAME" ||
        record.content !== `${tunnelId}.cfargotunnel.com` ||
        record.proxied !== true
      ) {
        throw new CloudflareProviderError("conflict");
      }
      return;
    }
    try {
      await this.#request(
        `/zones/${encodeURIComponent(this.#zoneId)}/dns_records`,
        {
          method: "POST",
          body: JSON.stringify({
            comment: this.#dnsComment(hostId),
            content: `${tunnelId}.cfargotunnel.com`,
            name: hostname,
            proxied: true,
            ttl: 1,
            type: "CNAME",
          }),
        },
        z.unknown()
      );
    } catch (error) {
      const recovered = await this.#dnsRecords(hostname).catch(() => []);
      if (
        recovered.length === 1 &&
        recovered[0]?.comment === this.#dnsComment(hostId) &&
        recovered[0].type === "CNAME" &&
        recovered[0].content === `${tunnelId}.cfargotunnel.com` &&
        recovered[0].proxied === true
      ) {
        return;
      }
      throw error;
    }
  }

  async #dnsRecords(hostname: string) {
    const query = new URLSearchParams({
      name: hostname,
      per_page: "1000",
    });
    const records = await this.#request(
      `/zones/${encodeURIComponent(this.#zoneId)}/dns_records?${query.toString()}`,
      { method: "GET" },
      z.array(z.unknown()).max(1000)
    );
    if (records.length >= 1000) {
      throw new CloudflareProviderError("conflict");
    }
    return records.map((record) => requireResult(dnsRecordSchema, record));
  }

  #tunnelName(hostId: string): string {
    return `chorus-host-${hostId.replaceAll("-", "")}`;
  }

  #dnsComment(hostId: string): string {
    return `chorus-host:${hostId}`;
  }

  async #request<T>(
    path: string,
    options: { body?: string; method: string },
    resultSchema: z.ZodType<T>
  ): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      await this.#beforeRequest?.();
      let response: Response;
      try {
        response = await this.#fetch(`${API_ORIGIN}${path}`, {
          body: options.body,
          headers: {
            Authorization: `Bearer ${this.#apiToken}`,
            "content-type": "application/json",
          },
          method: options.method,
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new CloudflareProviderError("unavailable");
      }

      const safeToRetry =
        response.status === 429 ||
        (response.status >= 500 &&
          ["GET", "PUT", "DELETE"].includes(options.method));
      if (safeToRetry && attempt < RETRY_LIMIT) {
        const delay = retryDelay(response, attempt);
        await response.body?.cancel();
        await wait(delay);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new CloudflareProviderError(
          response.status >= 500 || response.status === 429
            ? "unavailable"
            : "rejected"
        );
      }

      let input: unknown;
      try {
        input = await response.json();
      } catch {
        throw new CloudflareProviderError("invalid_response");
      }
      const envelope = envelopeSchema.safeParse(input);
      if (!envelope.success) {
        throw new CloudflareProviderError("invalid_response");
      }
      if (!envelope.data.success) {
        throw new CloudflareProviderError("rejected");
      }
      return requireResult(resultSchema, envelope.data.result);
    }
  }
}
