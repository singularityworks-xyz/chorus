import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  type HostRemoteStatus,
  REMOTE_INGRESS_HEADER,
  relayOperatorConfigSchema,
  validateRelayConnection,
} from "@chorus/contracts";
import { z } from "zod";
import { verifiedConnectorBinaries } from "./connector-binaries";
import {
  HostEnrollmentClient,
  RemoteConnectionError,
} from "./enrollment-client";
import { NativeHostConnector } from "./native-connector";
import { HostVault } from "./vault";

const portSchema = z.number().int().min(1).max(65_535);
const installationSchema = z.strictObject({
  operator: relayOperatorConfigSchema,
  binaryDirectory: z.string().min(1).refine(isAbsolute),
  ingressProvider: z.enum(["cloudflare", "frp"]).default("frp"),
  webPort: portSchema.default(3000),
  httpsPort: portSchema.default(2443),
  acmePort: portSchema.default(2080),
});

const MANAGED_LEASE_MS = 90_000;

type Availability = HostRemoteStatus["availability"];

export class HostRemoteAccess {
  readonly #availability: Availability;
  readonly #installation: z.infer<typeof installationSchema> | null;
  readonly #vault: HostVault | null;
  readonly #enrollment: HostEnrollmentClient | null;
  readonly #connector: NativeHostConnector | null;
  readonly #resetPairingSessions: () => void;
  readonly #shutdown = new AbortController();
  #error: HostRemoteStatus["error"] = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #queue: Promise<void> = Promise.resolve();
  #started = false;
  #nextPresenceAt = 0;
  #leaseExpiresAt = 0;
  #leaseTimer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  private constructor(
    availability: Availability,
    installation: z.infer<typeof installationSchema> | null = null,
    vault: HostVault | null = null,
    connector: NativeHostConnector | null = null,
    resetPairingSessions: () => void = () => undefined
  ) {
    this.#availability = availability;
    this.#installation = installation;
    this.#vault = vault;
    this.#connector = connector;
    this.#resetPairingSessions = resetPairingSessions;
    this.#enrollment =
      installation && vault
        ? new HostEnrollmentClient(
            installation.operator,
            vault,
            this.#shutdown.signal,
            installation.acmePort
          )
        : null;
  }

  static async open(options: {
    installationFile?: string;
    dataDir: string;
    servePort: number;
    isProduction: boolean;
    resetPairingSessions?: () => void;
  }): Promise<HostRemoteAccess> {
    if (!options.installationFile) {
      return new HostRemoteAccess("unconfigured");
    }

    if (!options.isProduction) {
      return new HostRemoteAccess("production_required");
    }
    let vault: HostVault | null = null;
    try {
      const raw = await readFile(options.installationFile, "utf8");
      if (raw.length > 16_384) {
        throw new Error("installation file too large");
      }
      const installation = installationSchema.parse(JSON.parse(raw));
      const ports = [
        options.servePort,
        installation.webPort,
        installation.httpsPort,
        installation.acmePort,
      ];
      if (new Set(ports).size !== ports.length) {
        throw new Error("conflicting host listener ports");
      }
      await verifiedConnectorBinaries(installation.binaryDirectory, {
        ingressProvider: installation.ingressProvider,
      });
      const directory = join(options.dataDir, "host");
      vault = await HostVault.open(directory);
      const saved = vault.connection();
      if (saved) {
        validateRelayConnection(
          saved,
          installation.operator,
          vault.identity().hostId
        );
      }
      const connector = new NativeHostConnector({
        accountOrigin: installation.operator.accountOrigin,
        directory,
        binaryDirectory: installation.binaryDirectory,
        servePort: options.servePort,
        webPort: installation.webPort,
        httpsPort: installation.httpsPort,
        acmePort: installation.acmePort,
      });
      const access = new HostRemoteAccess(
        "available",
        installation,
        vault,
        connector,
        options.resetPairingSessions
      );
      access.#schedule();
      return access;
    } catch {
      vault?.close();
      return new HostRemoteAccess("installation_error");
    }
  }

  get accountOrigin(): string | null {
    return this.#installation?.operator.accountOrigin ?? null;
  }

  status(): HostRemoteStatus {
    const connector = this.#connector?.status();
    const challenge = this.#enrollment?.challenge() ?? null;
    return {
      availability: this.#availability,
      state: this.#state(
        this.#vault?.enrollment() != null && !this.#vault.connection(),
        connector?.state
      ),
      error: this.#error ?? connector?.error ?? null,
      publicOrigin: connector?.publicOrigin ?? null,
      accountOrigin: this.accountOrigin,
      challenge,
      pairing: this.#enrollment?.pairing() ?? null,
      enrolled: this.#vault ? this.#vault.connection() !== null : false,
    };
  }

  #state(
    enrolling: boolean,
    connectorState?: HostRemoteStatus["state"]
  ): HostRemoteStatus["state"] {
    if (this.#error === "host_revoked" && this.#vault?.connection()) {
      return "revoked";
    }
    return enrolling ? "enrolling" : (connectorState ?? "disabled");
  }

  async #renewManagedLease(ready: boolean): Promise<void> {
    if (!this.#enrollment) {
      return;
    }
    const startedAt = Date.now();
    this.#nextPresenceAt = startedAt + 25_000 + Math.random() * 5000;
    try {
      await this.#enrollment.reportPresence(ready);
      this.#leaseExpiresAt = startedAt + MANAGED_LEASE_MS;
      clearTimeout(this.#leaseTimer);
      this.#leaseTimer = setTimeout(
        () => {
          this.#leaseExpiresAt = 0;
          this.#started = false;
          this.#error = "relay_unreachable";
          this.#connector?.forceKill();
        },
        Math.max(0, this.#leaseExpiresAt - Date.now())
      );
      this.#leaseTimer.unref();
      this.#error = null;
    } catch (error) {
      if (
        error instanceof RemoteConnectionError &&
        error.code === "host_revoked"
      ) {
        await this.#stopManagedConnector();
      }
      throw error;
    }
  }

  async #stopManagedConnector(): Promise<void> {
    clearTimeout(this.#leaseTimer);
    this.#leaseExpiresAt = 0;
    this.#started = false;
    await this.#connector?.stop();
  }

  beginPairing(replace = false): Promise<void> {
    return this.#serialize(async () => {
      if (
        !(
          this.#enrollment &&
          this.#vault?.connection() &&
          this.#vault.remoteEnabled()
        ) ||
        this.#connector?.status().state !== "ready"
      ) {
        throw new RemoteConnectionError("relay_rejected");
      }
      await this.#enrollment.beginPairing(replace);
      this.#error = null;
    });
  }

  verifyPairingHandoff(input: unknown) {
    return this.#serialize(() => {
      if (
        !(
          this.#enrollment &&
          this.#vault?.connection() &&
          this.#vault.remoteEnabled()
        ) ||
        this.#connector?.status().state !== "ready"
      ) {
        throw new RemoteConnectionError("relay_rejected");
      }
      return this.#enrollment.verifyPairingHandoff(input);
    });
  }

  completePairingHandoff(input: unknown): Promise<void> {
    return this.#serialize(async () => {
      if (!(this.#enrollment && this.#vault?.connection())) {
        throw new RemoteConnectionError("relay_rejected");
      }
      await this.#enrollment.completePairingHandoff(input);
    });
  }

  acceptsPairingRequest(request: Request, allowMissingOrigin = true): boolean {
    const connection = this.#vault?.connection();
    if (!connection) {
      return false;
    }
    const expectedOrigin = `https://${connection.hostname}`;
    const origin = request.headers.get("origin");
    if (
      (allowMissingOrigin
        ? origin !== null && origin !== expectedOrigin
        : origin !== expectedOrigin) ||
      request.headers.get("host")?.toLowerCase() !== connection.hostname
    ) {
      return false;
    }
    return (
      !("provider" in connection) ||
      request.headers.get(REMOTE_INGRESS_HEADER) === "cloudflare"
    );
  }

  begin(label: string): Promise<void> {
    return this.#serialize(async () => {
      if (!(this.#enrollment && this.#vault)) {
        throw new Error("enrollment unavailable");
      }
      if (this.#vault.connection()) {
        if (this.#error !== "host_revoked") {
          throw new Error("enrollment unavailable");
        }
        this.#resetPairingSessions();
        this.#vault.clearConnection();
        this.#vault.clearEnrollment();
      }
      await this.#enrollment.begin(label);
      this.#error = null;
    });
  }

  setEnabled(enabled: boolean): Promise<void> {
    return this.#serialize(async () => {
      if (!(this.#vault?.connection() && this.#connector)) {
        throw new Error("host not enrolled");
      }
      this.#vault.setRemoteEnabled(enabled);
      if (!enabled) {
        this.#vault.clearPairingIntent();
      }
      await this.#connector.stop();
      this.#started = false;
      this.#nextPresenceAt = 0;
      clearTimeout(this.#leaseTimer);
      this.#leaseExpiresAt = 0;
      this.#error = null;
      if (!enabled && this.#installation?.ingressProvider === "cloudflare") {
        await this.#enrollment
          ?.reportPresence(false, true)
          .catch(() => undefined);
      }
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#shutdown.abort();
    clearTimeout(this.#timer);
    clearTimeout(this.#leaseTimer);
    await this.#queue;
    await this.#connector?.stop();
    this.#vault?.close();
  }

  forceKill(): void {
    this.#closed = true;
    this.#shutdown.abort();
    clearTimeout(this.#timer);
    clearTimeout(this.#leaseTimer);
    this.#connector?.forceKill();
  }

  #serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(async () => {
      if (this.#closed) {
        throw new Error("remote access stopped");
      }
      return await work();
    });
    this.#queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async #refresh(): Promise<void> {
    if (this.#vault?.enrollment() && this.#enrollment) {
      await this.#enrollment.poll();
      this.#error = null;
    }
    const connection = this.#vault?.connection();
    const connector = this.#connector;
    if (!(connection && this.#vault?.remoteEnabled() && connector)) {
      return;
    }
    const managed =
      "provider" in connection && connection.provider === "cloudflare";
    if (managed) {
      const now = Date.now();
      if (this.#started && now >= this.#leaseExpiresAt) {
        await this.#stopManagedConnector();
        this.#error = "relay_unreachable";
      }
      if (now >= this.#nextPresenceAt) {
        await this.#renewManagedLease(connector.status().state === "ready");
      }
      if (Date.now() >= this.#leaseExpiresAt) {
        return;
      }
    }
    if (!this.#started) {
      await connector.start(connection);
      this.#started = !managed || Date.now() < this.#leaseExpiresAt;
    }
  }

  #schedule(): void {
    if (this.#closed) {
      return;
    }
    this.#timer = setTimeout(() => {
      this.#serialize(() => this.#refresh())
        .catch((error: unknown) => {
          this.#error =
            error instanceof RemoteConnectionError
              ? error.code
              : "relay_rejected";
        })
        .finally(() => this.#schedule());
    }, 3000);
    this.#timer.unref();
  }
}
