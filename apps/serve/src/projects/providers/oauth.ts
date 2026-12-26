import {
  isOpencodeProviderAuthPromptVisible,
  type OpencodeProviderAuthMethod,
  type OpencodeProviderOauthCompleteInput,
  type OpencodeProviderOauthCompleteResponse,
  type OpencodeProviderOauthStartInput,
  type OpencodeProviderOauthStartResponse,
  opencodeProviderAuthCatalogSchema,
  opencodeProviderOauthAuthorizationSchema,
} from "@chorus/contracts";
import type { OpenCodeAdapter } from "@chorus/oc-adapter";

const ATTEMPT_TTL_MS = 10 * 60_000;
const MAX_COMPLETED_ATTEMPTS = 32;
const REQUEST_TIMEOUT_MS = 8000;
const EXCHANGE_TIMEOUT_MS = 15 * 60_000;

type StartResult =
  | { kind: "started"; payload: OpencodeProviderOauthStartResponse }
  | { kind: "unsupported" | "busy" | "invalid_inputs" | "failed" };

type CompletedResult = Exclude<
  OpencodeProviderOauthCompleteResponse,
  { kind: "pending" }
>;

type Attempt =
  | { kind: "starting" }
  | {
      kind: "awaiting" | "exchanging";
      expiresAt: number;
      method: number;
      providerID: string;
      requestFingerprint: string;
      payload: OpencodeProviderOauthStartResponse;
    };

interface OAuthFlowOptions {
  enableProvider: (providerID: string) => Promise<string[]>;
  providers: Pick<
    OpenCodeAdapter["providers"],
    "getAuthMethods" | "authorizeOauth" | "completeOauth"
  >;
  waitForProviderWrites: () => Promise<unknown>;
}

export class ProviderOauthFlow {
  readonly #options: OAuthFlowOptions;
  readonly #completed = new Map<
    string,
    { expiresAt: number; result: CompletedResult }
  >();
  #attempt: Attempt | undefined;

  constructor(options: OAuthFlowOptions) {
    this.#options = options;
  }

  get inProgress() {
    this.#prune();
    return this.#attempt !== undefined;
  }

  async listMethods(
    providerID: string,
    signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  ) {
    const catalog = opencodeProviderAuthCatalogSchema.parse(
      await this.#options.providers.getAuthMethods({ providerID, signal })
    );
    return {
      methods: catalog.methods.flatMap(({ type, ...method }, index) =>
        type === "oauth" ? [{ ...method, method: index }] : []
      ),
    };
  }

  async start(input: OpencodeProviderOauthStartInput): Promise<StartResult> {
    this.#prune();
    const requestFingerprint = fingerprint(input);
    if (this.#attempt) {
      if (
        this.#attempt.kind !== "starting" &&
        this.#attempt.requestFingerprint === requestFingerprint
      ) {
        const { kind, payload } = this.#attempt;
        return {
          kind: "started",
          payload:
            kind === "exchanging" ? { ...payload, exchanging: true } : payload,
        };
      }
      return { kind: "busy" };
    }

    this.#attempt = { kind: "starting" };
    try {
      // A pending engine config write can dispose the instance that holds OAuth.
      await this.#options.waitForProviderWrites();
      const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const catalog = await this.listMethods(input.providerID, signal);
      const method = catalog.methods.find(
        (entry) => entry.method === input.method
      );
      if (!method) {
        return { kind: "unsupported" };
      }
      const inputs = selectInputs(method.prompts, input.inputs);
      if (!inputs) {
        return { kind: "invalid_inputs" };
      }

      const authorization = opencodeProviderOauthAuthorizationSchema.parse(
        await this.#options.providers.authorizeOauth({
          providerID: input.providerID,
          method: input.method,
          inputs,
          signal,
        })
      );
      const payload = { attemptID: crypto.randomUUID(), authorization };
      this.#attempt = {
        kind: "awaiting",
        expiresAt: Date.now() + ATTEMPT_TTL_MS,
        method: input.method,
        providerID: input.providerID,
        requestFingerprint,
        payload,
      };
      return { kind: "started", payload };
    } catch {
      return { kind: "failed" };
    } finally {
      if (this.#attempt.kind === "starting") {
        this.#attempt = undefined;
      }
    }
  }

  complete({
    attemptID,
    cancel,
    code,
  }: OpencodeProviderOauthCompleteInput): OpencodeProviderOauthCompleteResponse {
    this.#prune();
    const completed = this.#completed.get(attemptID);
    if (completed) {
      return completed.result;
    }
    const attempt = this.#attempt;
    if (
      !attempt ||
      attempt.kind === "starting" ||
      attempt.payload.attemptID !== attemptID
    ) {
      return { kind: "failed" };
    }
    if (attempt.kind === "exchanging") {
      return { kind: "pending" };
    }
    if (cancel) {
      this.#attempt = undefined;
      return { kind: "failed" };
    }
    if (attempt.payload.authorization.method === "code" && !code) {
      return { kind: "failed" };
    }
    this.#attempt = { ...attempt, kind: "exchanging" };
    this.#exchange({
      providerID: attempt.providerID,
      method: attempt.method,
      code: attempt.payload.authorization.method === "code" ? code : undefined,
    }).then((result) => {
      this.#completed.set(attemptID, {
        expiresAt: Date.now() + ATTEMPT_TTL_MS,
        result,
      });
      this.#attempt = undefined;
    });
    return { kind: "pending" };
  }

  async #exchange(
    input: Parameters<OAuthFlowOptions["providers"]["completeOauth"]>[0]
  ): Promise<CompletedResult> {
    try {
      if (
        await this.#options.providers.completeOauth({
          ...input,
          signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
        })
      ) {
        return {
          kind: "configured",
          providerIDs: await this.#options.enableProvider(input.providerID),
        };
      }
    } catch {
      return { kind: "failed" };
    }
    return { kind: "failed" };
  }

  #prune() {
    const now = Date.now();
    if (this.#attempt?.kind === "awaiting" && this.#attempt.expiresAt <= now) {
      this.#attempt = undefined;
    }
    for (const [id, completed] of this.#completed) {
      if (
        completed.expiresAt <= now ||
        this.#completed.size >= MAX_COMPLETED_ATTEMPTS
      ) {
        this.#completed.delete(id);
      } else {
        break;
      }
    }
  }
}

function fingerprint(input: OpencodeProviderOauthStartInput) {
  return Bun.CryptoHasher.hash(
    "sha256",
    JSON.stringify([
      input.providerID,
      input.method,
      Object.entries(input.inputs ?? {}).sort(([left], [right]) =>
        left.localeCompare(right)
      ),
    ]),
    "hex"
  );
}

function selectInputs(
  prompts: OpencodeProviderAuthMethod["prompts"] = [],
  inputs: Record<string, string> = {}
) {
  const selected: Record<string, string> = {};
  for (const prompt of prompts) {
    if (!isOpencodeProviderAuthPromptVisible(prompt, selected)) {
      continue;
    }
    const value = Object.hasOwn(inputs, prompt.key)
      ? inputs[prompt.key]
      : undefined;
    let selectedValue = value;
    if (prompt.type === "select") {
      const choice = value || prompt.options[0]?.value;
      if (
        !(choice && prompt.options.some((option) => option.value === choice))
      ) {
        return null;
      }
      selectedValue = choice;
    }
    if (selectedValue) {
      Object.defineProperty(selected, prompt.key, {
        value: selectedValue,
        configurable: true,
        enumerable: true,
      });
    }
  }
  return selected;
}
