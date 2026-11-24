"use client";

import type { HostRemoteStatus } from "@chorus/contracts";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { useRemoteAccess } from "./use-remote-access";

const STATE_LABELS: Record<HostRemoteStatus["state"], string> = {
  disabled: "Off",
  enrolling: "Waiting for account approval",
  connecting: "Connecting",
  securing: "Securing your connection",
  ready: "Ready",
  reconnecting: "Reconnecting",
  revoked: "Access removed",
  error: "Connection needs attention",
};

const AVAILABILITY_MESSAGES: Record<
  HostRemoteStatus["availability"],
  string | null
> = {
  unconfigured: "Internet access is not configured in this installation.",
  production_required:
    "Internet access requires the installed production version of Chorus.",
  installation_error:
    "The remote connector needs repair. Your local workspace is still available.",
  available: null,
};

function AvailabilityNotice({
  availability,
}: {
  availability: HostRemoteStatus["availability"];
}) {
  const message = AVAILABILITY_MESSAGES[availability];
  return message ? (
    <p className="text-white/55" role="status">
      {message}
    </p>
  ) : null;
}

function EnrollmentApproval({
  challenge,
}: {
  challenge: NonNullable<HostRemoteStatus["challenge"]>;
}) {
  return (
    <div className="space-y-2 border border-white/10 p-2.5">
      <p className="text-white/65">
        Sign in with Google or GitHub, compare this fingerprint, then approve
        this computer.
      </p>
      <code className="block select-all break-all text-[10px] text-white/65">
        {challenge.keyFingerprint}
      </code>
      <a
        className="inline-flex min-h-11 items-center rounded-md border border-white/12 px-3 py-2 text-white/90"
        href={challenge.verificationUrl}
        rel="noopener noreferrer"
        target="_blank"
      >
        Approve computer
      </a>
      <p className="text-white/40">
        Approval expires {new Date(challenge.expiresAt).toLocaleTimeString()}.
      </p>
    </div>
  );
}

function ConnectionStatus({ data }: { data: HostRemoteStatus | null }) {
  if (data?.availability !== "available") {
    return null;
  }
  return (
    <span
      aria-live="polite"
      className={data.state === "ready" ? "text-emerald-300" : "text-white/50"}
    >
      {STATE_LABELS[data.state]}
    </span>
  );
}

function ConnectorError({
  error,
}: {
  error: HostRemoteStatus["error"] | undefined;
}) {
  if (!error) {
    return null;
  }
  return (
    <p className="text-amber-200" role="status">
      {error === "connector_unavailable"
        ? "The connector could not start. Try resuming access; if this continues, repair your Chorus installation."
        : "The remote connection is not ready. Check internet access and account approval."}
    </p>
  );
}

function PairingQr({
  image,
  failed,
}: {
  image: string | null;
  failed: boolean;
}) {
  if (image) {
    return (
      // The QR image is generated locally. Its fragment stays out of network requests.
      // biome-ignore lint/performance/noImgElement: a local QR data URI has no remote image route
      <img
        alt="Scan this QR code with your phone to open Chorus pairing"
        className="h-48 w-48"
        height={192}
        src={image}
        width={192}
      />
    );
  }
  return (
    <p className="text-center text-black/65 text-xs" role="status">
      {failed ? "QR unavailable. Use the code beside it." : "Preparing QR…"}
    </p>
  );
}

function PairingCard({
  busy,
  copied,
  onCopy,
  onGenerate,
  pairing,
}: {
  busy: boolean;
  copied: boolean;
  onCopy: (code: string) => void;
  onGenerate: () => void;
  pairing: NonNullable<HostRemoteStatus["pairing"]>;
}) {
  const [qrImage, setQrImage] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setQrImage(null);
    setQrError(false);
    QRCode.toDataURL(pairing.qrUrl, {
      color: { dark: "#111318", light: "#ffffff" },
      errorCorrectionLevel: "M",
      margin: 2,
      width: 240,
    })
      .then((image) => {
        if (!cancelled) {
          setQrImage(image);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pairing.qrUrl]);

  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const seconds = Math.max(
    0,
    Math.ceil((pairing.expiresAt - (now ?? pairing.expiresAt)) / 1000)
  );
  const expired = now !== null && seconds === 0;
  const pairingPage = `${new URL(pairing.qrUrl).origin}/pair`;

  return (
    <div className="space-y-3 rounded-md border border-white/10 bg-white/4 p-3">
      <p className="font-medium text-white/85">Connect another device</p>
      {expired ? (
        <p className="text-amber-200" role="status">
          This code expired. Create a new one to connect a device.
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
          <div className="grid min-h-48 place-items-center bg-white p-3">
            <PairingQr failed={qrError} image={qrImage} />
          </div>
          <div className="space-y-2">
            <p className="text-white/60">
              Scan with your phone camera, or open the account page and enter
              this code.
            </p>
            <code className="block select-all text-white text-xl tracking-[0.16em]">
              {pairing.manualCode}
            </code>
            <button
              className="min-h-11 rounded-md border border-white/12 px-3 py-2 text-white/80"
              disabled={busy}
              onClick={() => onCopy(pairing.manualCode)}
              type="button"
            >
              {copied ? "Code copied" : "Copy code"}
            </button>
            <a
              className="block break-all text-sky-200 underline underline-offset-2"
              href={pairingPage}
              rel="noopener noreferrer"
              target="_blank"
            >
              Open account pairing page
            </a>
            <p className="text-white/60">
              {now === null
                ? "Code expires soon"
                : `Code expires in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}
            </p>
          </div>
        </div>
      )}
      <button
        className="min-h-11 rounded-md border border-white/12 px-3 py-2 text-white/80 disabled:opacity-50"
        disabled={busy}
        onClick={onGenerate}
        type="button"
      >
        {busy ? "Preparing…" : "Create new code"}
      </button>
    </div>
  );
}

function EnrollmentControls({
  busy,
  data,
  label,
  onEnable,
  onLabelChange,
}: {
  busy: boolean;
  data: HostRemoteStatus;
  label: string;
  onEnable: () => Promise<void>;
  onLabelChange: (label: string) => void;
}) {
  if (data.challenge) {
    return <EnrollmentApproval challenge={data.challenge} />;
  }
  if (data.state === "enrolling") {
    return (
      <p className="text-white/65">Waiting for the relay to finish setup.</p>
    );
  }
  if (
    data.availability !== "available" ||
    (data.enrolled && data.state !== "revoked")
  ) {
    return null;
  }
  return (
    <div className="space-y-2">
      <label className="block text-white/60" htmlFor="remote-host-label">
        Computer name
      </label>
      <input
        className="w-full border border-white/12 bg-black/20 px-2 py-2 text-white/85"
        id="remote-host-label"
        maxLength={80}
        onChange={(event) => onLabelChange(event.target.value)}
        value={label}
      />
      <button
        className="min-h-11 w-full rounded-md border border-white/12 px-3 py-2 text-white/85 disabled:opacity-50"
        disabled={busy || !label.trim()}
        onClick={onEnable}
        type="button"
      >
        {busy ? "Preparing…" : "Enable internet access"}
      </button>
    </div>
  );
}

function RemoteConnectionControls({
  busy,
  copied,
  copiedCode,
  data,
  onBeginPairing,
  onChange,
  onCopyAddress,
  onCopyCode,
}: {
  busy: boolean;
  copied: boolean;
  copiedCode: boolean;
  data: HostRemoteStatus;
  onBeginPairing: (replace?: boolean) => Promise<void>;
  onChange: (enabled: boolean) => Promise<void>;
  onCopyAddress: () => Promise<void>;
  onCopyCode: (code: string) => Promise<void>;
}) {
  const resumable = ["disabled", "error"].includes(data.state);
  return (
    <>
      {data.publicOrigin ? (
        <div className="space-y-2 rounded-md border border-white/10 bg-white/4 p-2.5">
          <p className="text-white/60">
            Bookmark this address on your other device after pairing it.
          </p>
          <code className="block select-all break-all text-white/85">
            {data.publicOrigin}
          </code>
          <button
            className="min-h-11 rounded-md border border-white/12 px-3 py-2 text-white/80"
            onClick={onCopyAddress}
            type="button"
          >
            {copied ? "Address copied" : "Copy address"}
          </button>
        </div>
      ) : null}
      {data.enrolled && data.state === "ready" && !data.pairing ? (
        <button
          className="min-h-11 w-full rounded-md border border-white/12 px-3 py-2 text-white/85 disabled:opacity-50"
          disabled={busy}
          onClick={() => onBeginPairing()}
          type="button"
        >
          {busy ? "Preparing secure code…" : "Connect another device"}
        </button>
      ) : null}
      {data.pairing && data.state === "ready" ? (
        <PairingCard
          busy={busy}
          copied={copiedCode}
          onCopy={onCopyCode}
          onGenerate={() => onBeginPairing(true)}
          pairing={data.pairing}
        />
      ) : null}
      {data.enrolled && data.state !== "revoked" ? (
        <button
          className="min-h-11 rounded-md border border-white/12 px-3 py-2 text-white/75 disabled:opacity-50"
          disabled={busy}
          onClick={() => onChange(resumable)}
          type="button"
        >
          {resumable ? "Resume internet access" : "Pause internet access"}
        </button>
      ) : null}
    </>
  );
}

export function RemoteAccessPanel() {
  const {
    data,
    error,
    busy,
    label,
    setLabel,
    copied,
    copiedCode,
    change,
    beginPairing,
    copyAddress,
    copyPairingCode,
  } = useRemoteAccess();
  return (
    <section
      aria-label="Internet access"
      className="space-y-3 border-white/8 border-b pb-4 text-[11px]"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium text-[12px] text-white/88">
          Internet access
        </h3>
        <ConnectionStatus data={data} />
      </div>
      <p className="text-white/48 leading-relaxed">
        Reach this Chorus host from your phone on any network. Your work runs
        here; keep this computer awake.
      </p>
      {data ? <AvailabilityNotice availability={data.availability} /> : null}
      {data ? (
        <EnrollmentControls
          busy={busy}
          data={data}
          label={label}
          onEnable={() => change("enrollment", { label: label.trim() })}
          onLabelChange={setLabel}
        />
      ) : null}
      {data ? (
        <RemoteConnectionControls
          busy={busy}
          copied={copied}
          copiedCode={copiedCode}
          data={data}
          onBeginPairing={beginPairing}
          onChange={(enabled) => change("connection", { enabled })}
          onCopyAddress={copyAddress}
          onCopyCode={copyPairingCode}
        />
      ) : null}
      <ConnectorError error={data?.error} />
      {error ? (
        <p className="text-rose-300" role="alert">
          {error}
        </p>
      ) : null}
      {data || error ? null : (
        <p className="text-white/40" role="status">
          Checking connection…
        </p>
      )}
    </section>
  );
}
