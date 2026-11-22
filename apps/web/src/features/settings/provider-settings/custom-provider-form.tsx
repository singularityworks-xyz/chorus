import {
  type OpencodeConfigureCustomProviderInput,
  opencodeConfigureCustomProviderInputSchema,
} from "@chorus/contracts";
import { ChevronDownIcon, LinkIcon, PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { SettingsActionItem } from "./provider-settings-rows";

const inputClass =
  "h-8 w-full min-w-0 border border-white/12 bg-black/20 px-2 text-[13px] text-white/90 outline-none placeholder:text-white/35 focus:border-cyan-300/60";
const labelClass = "flex min-w-0 flex-col gap-1 text-[11px] text-white/70";

type ConfigureCustomProvider = (
  input: OpencodeConfigureCustomProviderInput
) => Promise<string | null>;

export function CustomProviderAction({
  canManageCredentials,
  onConfigure,
}: {
  canManageCredentials: boolean;
  onConfigure: ConfigureCustomProvider;
}) {
  const [open, setOpen] = useState(false);
  const formID = useId();

  return (
    <div>
      <SettingsActionItem
        aria-controls={open ? formID : undefined}
        aria-expanded={open}
        className="w-full"
        onClick={() => setOpen(!open)}
      >
        <span className="flex size-8 shrink-0 items-center justify-center border border-white/8 bg-white/[0.03] text-white/62">
          <LinkIcon aria-hidden className="size-3.5" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[11px] uppercase tracking-[0.08em]">
            Custom endpoint
          </span>
          <span className="text-[10px] text-white/48">
            Connect an OpenAI-compatible API
          </span>
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-white/50",
            open && "rotate-180"
          )}
        />
      </SettingsActionItem>
      {open ? (
        <div
          className="border border-white/8 border-t-0 bg-white/[0.025] p-3"
          id={formID}
        >
          {canManageCredentials ? (
            <CustomProviderForm onConfigure={onConfigure} />
          ) : (
            <p className="text-[11px] text-white/60">
              Open Chorus on the host to configure a custom endpoint.
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

function CustomProviderForm({
  onConfigure,
}: {
  onConfigure: ConfigureCustomProvider;
}) {
  const [rows, setRows] = useState([0]);
  const nextRow = useRef(1);
  const [state, setState] = useState<
    { kind: "idle" | "saving" } | { kind: "error" | "saved"; message: string }
  >({ kind: "idle" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.kind === "saving") {
      return;
    }

    const form = event.currentTarget;
    const values = new FormData(form);
    const key = values.get("apiKey");
    const input = opencodeConfigureCustomProviderInputSchema.safeParse({
      apiKey: typeof key === "string" ? key.trim() || undefined : undefined,
      baseURL: values.get("baseURL"),
      models: rows.map((id) => ({
        id: values.get(`modelID-${id}`),
        name: values.get(`modelName-${id}`),
      })),
      name: values.get("name"),
      providerID: values.get("providerID"),
    });
    if (!input.success) {
      setState({
        kind: "error",
        message:
          input.error.issues[0]?.message ?? "Check the endpoint details.",
      });
      return;
    }

    setState({ kind: "saving" });
    const error = await onConfigure(input.data);
    if (error) {
      setState({ kind: "error", message: error });
      return;
    }
    form.reset();
    setRows([0]);
    setState({
      kind: "saved",
      message: `${input.data.name} is available in the model picker.`,
    });
  }

  return (
    <form onSubmit={submit}>
      <fieldset
        className="grid min-w-0 gap-3 sm:grid-cols-2"
        disabled={state.kind === "saving"}
      >
        <label className={labelClass}>
          Provider name
          <input
            className={inputClass}
            maxLength={120}
            name="name"
            placeholder="My Gateway"
            required
          />
        </label>
        <label className={labelClass}>
          Provider ID
          <input
            autoCapitalize="none"
            className={inputClass}
            maxLength={63}
            name="providerID"
            placeholder="my-gateway"
            required
            spellCheck={false}
          />
        </label>
        <label className={labelClass}>
          Base URL
          <input
            autoCapitalize="none"
            className={inputClass}
            maxLength={2048}
            name="baseURL"
            placeholder="https://gateway.example/v1"
            required
            spellCheck={false}
            type="url"
          />
        </label>
        <label className={labelClass}>
          <span>
            API key <span className="text-white/42">(optional)</span>
          </span>
          <input
            autoComplete="off"
            className={cn(inputClass, "ph-no-capture")}
            maxLength={4096}
            name="apiKey"
            placeholder="Enter API key"
            type="password"
          />
        </label>
        <fieldset className="min-w-0 space-y-2 border-white/8 border-t pt-2 sm:col-span-2">
          <legend className="pr-2 font-medium text-[11px] text-white/78">
            Models
          </legend>
          {rows.map((id, index) => (
            <div
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2rem] items-end gap-2"
              key={id}
            >
              <label className={labelClass}>
                {index === 0 ? (
                  "Model ID"
                ) : (
                  <span className="sr-only">Model {index + 1} ID</span>
                )}
                <input
                  autoCapitalize="none"
                  className={inputClass}
                  maxLength={256}
                  name={`modelID-${id}`}
                  placeholder="my-model"
                  required
                  spellCheck={false}
                />
              </label>
              <label className={labelClass}>
                {index === 0 ? (
                  "Model name"
                ) : (
                  <span className="sr-only">Model {index + 1} name</span>
                )}
                <input
                  className={inputClass}
                  maxLength={120}
                  name={`modelName-${id}`}
                  placeholder="My Model"
                  required
                />
              </label>
              <button
                aria-label={`Remove model ${index + 1}`}
                className="flex size-8 items-center justify-center text-white/50 hover:bg-white/5 hover:text-white focus-visible:outline-cyan-300/60 disabled:invisible"
                disabled={rows.length === 1}
                onClick={() => setRows(rows.filter((row) => row !== id))}
                type="button"
              >
                <XIcon aria-hidden className="size-3.5" />
              </button>
            </div>
          ))}
        </fieldset>
        <p className="text-[10px] text-white/42 leading-4 sm:col-span-2">
          Provider IDs stay tied to their endpoint. Use a new ID to switch
          hosts. Supplied keys are checked through the endpoint’s /models route.
        </p>
        <div className="flex items-center justify-between gap-2 sm:col-span-2">
          <button
            className="flex h-8 items-center gap-1.5 px-1.5 text-[11px] text-white/65 hover:bg-white/5 hover:text-white focus-visible:outline-cyan-300/60 disabled:opacity-50"
            disabled={rows.length >= 50}
            onClick={() => {
              setRows([...rows, nextRow.current]);
              nextRow.current += 1;
            }}
            type="button"
          >
            <PlusIcon aria-hidden className="size-3.5" />
            Add model
          </button>
          <button
            className="h-8 shrink-0 border border-cyan-400/20 bg-cyan-400/[0.07] px-3 text-[11px] text-cyan-100 hover:bg-cyan-400/[0.14] focus-visible:outline-cyan-300/60 disabled:opacity-50"
            type="submit"
          >
            {state.kind === "saving" ? "Configuring…" : "Configure endpoint"}
          </button>
        </div>
      </fieldset>
      {state.kind === "error" ? (
        <p className="mt-2 text-[11px] text-rose-200" role="alert">
          {state.message}
        </p>
      ) : null}
      {state.kind === "saved" ? (
        <p className="mt-2 text-[11px] text-emerald-200" role="status">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
