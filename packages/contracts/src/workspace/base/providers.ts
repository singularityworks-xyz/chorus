import { z } from "zod";
import { isLocalHttpOrigin } from "../../auth/local-origin";
import { modelSelectionSchema } from "./models";

export const opencodeModelSummarySchema = z.object({
  attachment: z.boolean().default(false),
  connected: z.boolean(),
  modelID: z.string().min(1),
  name: z.string().min(1),
  providerID: z.string().min(1),
  providerName: z.string().min(1),
  reasoning: z.boolean().default(false),
  releaseDate: z.string().default(""),
  status: z
    .union([
      z.literal("active"),
      z.literal("alpha"),
      z.literal("beta"),
      z.literal("deprecated"),
    ])
    .optional(),
  temperature: z.boolean().default(false),
  toolCall: z.boolean().default(false),
});

export const opencodeModelCatalogSchema = z.object({
  defaultModel: modelSelectionSchema.optional(),
  models: z.array(opencodeModelSummarySchema),
});

export const opencodeProviderStatusSchema = z.object({
  apiKeyValidationMayUseModel: z.boolean().optional(),
  connected: z.boolean(),
  id: z.string().min(1),
  modelCount: z.number().int().nonnegative(),
  name: z.string().min(1),
  supportsApi: z.boolean(),
  supportsApiKeySetup: z.boolean(),
  supportsOauth: z.boolean(),
});

export const opencodeProviderCatalogSchema = z.object({
  providers: z.array(opencodeProviderStatusSchema),
});

export const opencodeCredentialSummarySchema = z.object({
  id: z.string().min(1),
  type: z.union([z.literal("api"), z.literal("oauth"), z.literal("wellknown")]),
});

export const opencodeCredentialCatalogSchema = z.object({
  credentials: z.array(opencodeCredentialSummarySchema),
});

export const opencodeConfiguredProviderCatalogSchema = z.object({
  providerIDs: z.array(z.string().min(1)),
});

export const opencodeConfigureProviderResponseSchema = z.object({
  configured: z.boolean(),
  providerIDs: z.array(z.string().min(1)),
});

export const opencodeProviderAuthPromptTextSchema = z.object({
  key: z.string().min(1),
  message: z.string().min(1),
  placeholder: z.string().optional(),
  type: z.literal("text"),
  when: z
    .object({
      key: z.string().min(1),
      op: z.union([z.literal("eq"), z.literal("neq")]),
      value: z.string().min(1),
    })
    .optional(),
});

export const opencodeProviderAuthPromptSelectSchema = z.object({
  key: z.string().min(1),
  message: z.string().min(1),
  options: z.array(
    z.object({
      hint: z.string().optional(),
      label: z.string().min(1),
      value: z.string().min(1),
    })
  ),
  type: z.literal("select"),
  when: z
    .object({
      key: z.string().min(1),
      op: z.union([z.literal("eq"), z.literal("neq")]),
      value: z.string().min(1),
    })
    .optional(),
});

export const opencodeProviderAuthMethodSchema = z.object({
  label: z.string().min(1),
  prompts: z
    .array(
      z.union([
        opencodeProviderAuthPromptTextSchema,
        opencodeProviderAuthPromptSelectSchema,
      ])
    )
    .optional(),
  type: z.union([z.literal("oauth"), z.literal("api")]),
});

export const opencodeProviderAuthCatalogSchema = z.object({
  methods: z.array(opencodeProviderAuthMethodSchema),
});

export const opencodeProviderOauthAuthorizationSchema = z.object({
  instructions: z.string().min(1),
  method: z.union([z.literal("auto"), z.literal("code")]),
  url: z
    .string()
    .max(8192)
    .refine((value) => {
      if (!URL.canParse(value)) {
        return false;
      }
      const url = new URL(value);
      return (
        !(url.username || url.password) &&
        (url.protocol === "https:" || isLocalHttpOrigin(url.origin))
      );
    }),
});

export const opencodeProviderApiAuthInputSchema = z.object({
  directory: z.string().min(1),
  key: z.string().min(1),
  providerID: z.string().min(1),
});

export const opencodeConfigureProviderInputSchema = z.object({
  directory: z.string().min(1).optional(),
  providerID: z.string().min(1),
});

export const opencodeProviderApiKeyRequestSchema =
  opencodeConfigureProviderInputSchema.pick({ providerID: true });

export const opencodeConfigureProviderApiKeyInputSchema =
  opencodeProviderApiKeyRequestSchema.extend({
    key: z.string().trim().min(1).max(4096),
  });

const customProviderIDPattern = /^[a-z0-9][a-z0-9_-]*$/;
const customProviderURLSuffix = /[?#]/;
const openCodeConfigVariable = /\{(?:env|file):/;
const trailingSlashes = /\/+$/;

const customProviderBaseURLSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    if (!URL.canParse(value)) {
      return false;
    }
    const url = new URL(value);
    return (
      !(
        url.username ||
        url.password ||
        customProviderURLSuffix.test(url.href)
      ) &&
      (url.protocol === "https:" || isLocalHttpOrigin(url.origin))
    );
  }, "Enter an HTTPS base URL or a localhost HTTP URL without a query or fragment.")
  .transform((value) => new URL(value).href.replace(trailingSlashes, ""));

export const opencodeConfigureCustomProviderInputSchema = z
  .object({
    apiKey: opencodeConfigureProviderApiKeyInputSchema.shape.key.optional(),
    baseURL: customProviderBaseURLSchema,
    models: z
      .array(
        z.object({
          id: z
            .string()
            .trim()
            .min(1, "Enter a model ID.")
            .max(256, "Enter a model ID of at most 256 characters.")
            .refine(
              (id) => !Object.hasOwn(Object.prototype, id),
              "Enter a different model ID."
            ),
          name: z
            .string()
            .trim()
            .min(1, "Enter a model name.")
            .max(120, "Enter a model name of at most 120 characters."),
        })
      )
      .min(1, "Add at least one model.")
      .max(50, "Add at most 50 models.")
      .refine(
        (models) => new Set(models.map(({ id }) => id)).size === models.length,
        "Each model must have a unique ID."
      ),
    name: z
      .string()
      .trim()
      .min(1, "Enter a provider name.")
      .max(120, "Enter a provider name of at most 120 characters."),
    providerID: z
      .string()
      .trim()
      .max(63)
      .regex(
        customProviderIDPattern,
        "Use lowercase letters, numbers, hyphens or underscores for the provider ID. Start with a letter or number."
      )
      .refine(
        (id) => !Object.hasOwn(Object.prototype, id),
        "Enter a different provider ID."
      ),
  })
  .refine(
    ({ baseURL, models, name }) =>
      ![
        baseURL,
        name,
        ...models.flatMap((model) => [model.id, model.name]),
      ].some((value) => openCodeConfigVariable.test(value)),
    "Enter literal endpoint and model details without OpenCode environment or file substitutions."
  );

export const opencodeProviderApiKeyResponseSchema =
  opencodeProviderApiKeyRequestSchema.extend({
    key: z.string().min(1).nullable(),
  });

const oauthMethodIndexSchema = z.number().int().nonnegative();

export const opencodeProviderOauthMethodsSchema = z.object({
  methods: z.array(
    opencodeProviderAuthMethodSchema.omit({ type: true }).extend({
      method: oauthMethodIndexSchema,
    })
  ),
});

export const opencodeProviderOauthStartInputSchema =
  opencodeProviderApiKeyRequestSchema.extend({
    inputs: z
      .record(z.string().min(1).max(80), z.string().trim().max(2048))
      .refine((inputs) => Object.keys(inputs).length <= 32)
      .optional(),
    method: oauthMethodIndexSchema,
  });

export const opencodeProviderOauthStartResponseSchema = z.object({
  attemptID: z.uuid(),
  authorization: opencodeProviderOauthAuthorizationSchema,
  exchanging: z.literal(true).optional(),
});

export const opencodeProviderOauthCompleteInputSchema = z.object({
  attemptID: z.uuid(),
  cancel: z.literal(true).optional(),
  code: z.string().trim().min(1).max(8192).optional(),
});

export const opencodeProviderOauthCompleteResponseSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("pending") }),
    z.object({ kind: z.literal("failed") }),
    z.object({
      kind: z.literal("configured"),
      providerIDs: opencodeConfigureProviderResponseSchema.shape.providerIDs,
    }),
  ]
);

export type OpencodeModelSummary = z.infer<typeof opencodeModelSummarySchema>;

export type OpencodeModelCatalog = z.infer<typeof opencodeModelCatalogSchema>;

export type OpencodeProviderStatus = z.infer<
  typeof opencodeProviderStatusSchema
>;

export type OpencodeProviderCatalog = z.infer<
  typeof opencodeProviderCatalogSchema
>;

export type OpencodeCredentialSummary = z.infer<
  typeof opencodeCredentialSummarySchema
>;

export type OpencodeCredentialCatalog = z.infer<
  typeof opencodeCredentialCatalogSchema
>;

export type OpencodeConfiguredProviderCatalog = z.infer<
  typeof opencodeConfiguredProviderCatalogSchema
>;

export type OpencodeProviderAuthMethod = z.infer<
  typeof opencodeProviderAuthMethodSchema
>;

export type OpencodeProviderAuthCatalog = z.infer<
  typeof opencodeProviderAuthCatalogSchema
>;

export type OpencodeProviderOauthAuthorization = z.infer<
  typeof opencodeProviderOauthAuthorizationSchema
>;

export type OpencodeProviderApiAuthInput = z.infer<
  typeof opencodeProviderApiAuthInputSchema
>;

export type OpencodeConfigureProviderInput = z.infer<
  typeof opencodeConfigureProviderInputSchema
>;

export type OpencodeConfigureProviderApiKeyInput = z.infer<
  typeof opencodeConfigureProviderApiKeyInputSchema
>;

export type OpencodeConfigureCustomProviderInput = z.infer<
  typeof opencodeConfigureCustomProviderInputSchema
>;

export type OpencodeProviderOauthStartInput = z.infer<
  typeof opencodeProviderOauthStartInputSchema
>;

export type OpencodeProviderOauthStartResponse = z.infer<
  typeof opencodeProviderOauthStartResponseSchema
>;

export type OpencodeProviderOauthCompleteInput = z.infer<
  typeof opencodeProviderOauthCompleteInputSchema
>;

export type OpencodeProviderOauthCompleteResponse = z.infer<
  typeof opencodeProviderOauthCompleteResponseSchema
>;

export function isOpencodeProviderAuthPromptVisible(
  prompt: Pick<z.infer<typeof opencodeProviderAuthPromptTextSchema>, "when">,
  inputs: Readonly<Record<string, string>>
): boolean {
  const when = prompt.when;
  if (!when) {
    return true;
  }
  const value = Object.hasOwn(inputs, when.key) ? inputs[when.key] : undefined;
  return when.op === "eq" ? value === when.value : value !== when.value;
}
