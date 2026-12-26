import { relayMachineConnectionSchema } from "@chorus/contracts";
import type { SecretEnvelope } from "@chorus/security";
import {
  CloudflareProviderError,
  type RelayCloudflareProvisioner,
} from "../cloudflare/provider";
import { type RelayRegistry, RelayRegistryError } from "../registry/service";

export interface ProvisioningJob {
  accountId: string;
  attempts: number;
  enrollmentId: string;
  hostId: string;
}
interface Dependencies {
  envelope: SecretEnvelope;
  provider: RelayCloudflareProvisioner;
  registry: RelayRegistry;
}

const MAX_ATTEMPTS = 8;

async function claim(registry: RelayRegistry, job: ProvisioningJob) {
  const result = await registry.pool.query<{
    hostname: string;
    originPort: number;
    attempts: number;
  }>(
    `UPDATE relay_enrollments e
   SET next_attempt_at=now()+interval '2 minutes', provisioning_attempts=provisioning_attempts+1
   FROM relay_hosts h
   WHERE e.enrollment_id=$1 AND e.host_id=$2 AND h.host_id=e.host_id AND h.account_id=$3
     AND h.ingress_provider='cloudflare' AND NOT h.revoked AND NOT h.ready
     AND e.provisioning_attempts<$4 AND e.status='provisioning' AND e.expires_at>now() AND e.next_attempt_at<=now()
   RETURNING h.hostname,e.origin_port AS "originPort",e.provisioning_attempts AS attempts`,
    [job.enrollmentId, job.hostId, job.accountId, MAX_ATTEMPTS]
  );
  return result.rows[0];
}

async function recordFailure(
  registry: RelayRegistry,
  job: ProvisioningJob,
  attempts: number,
  error: unknown
) {
  const terminal =
    attempts >= MAX_ATTEMPTS ||
    (error instanceof CloudflareProviderError &&
      (error.code === "conflict" || error.code === "rejected"));
  if (!terminal) {
    const delay = Math.min(900, 15 * 2 ** (attempts - 1));
    await registry.pool.query(
      `UPDATE relay_enrollments SET next_attempt_at=now()+($3::double precision * interval '1 second')
     WHERE enrollment_id=$1 AND status='provisioning' AND provisioning_attempts=$2`,
      [job.enrollmentId, attempts, delay]
    );
    return;
  }
  await markFailed(registry, job, attempts);
}

async function markFailed(
  registry: RelayRegistry,
  job: ProvisioningJob,
  attempts: number
) {
  await registry.transaction(async (client) => {
    const result = await client.query(
      `UPDATE relay_hosts SET revoked=true,cleanup_after=now()
     WHERE host_id=$1 AND account_id=$2 AND NOT revoked AND NOT ready AND ingress_provider='cloudflare'
     AND EXISTS (SELECT 1 FROM relay_enrollments WHERE enrollment_id=$3 AND host_id=$1
       AND status='provisioning' AND provisioning_attempts=$4)`,
      [job.hostId, job.accountId, job.enrollmentId, attempts]
    );
    if (result.rowCount === 1) {
      await client.query(
        `UPDATE relay_enrollments SET status='cancelled',provisioning_failed=true,
       expires_at=now()+interval '5 minutes',credential_envelope=NULL WHERE enrollment_id=$1`,
        [job.enrollmentId]
      );
    }
  });
}

export async function provisionDueHost(
  deps: Dependencies,
  job: ProvisioningJob
) {
  const { registry, provider, envelope } = deps;
  // An interrupted final attempt must not grant another provider call.
  if (job.attempts >= MAX_ATTEMPTS) {
    await markFailed(registry, job, job.attempts);
    return;
  }
  const lease = await claim(registry, job);
  if (!lease) {
    return;
  }
  try {
    const tunnel = await provider.provision({
      hostId: job.hostId,
      hostname: lease.hostname,
      originPort: lease.originPort,
    });
    if (tunnel.hostId !== job.hostId || tunnel.hostname !== lease.hostname) {
      throw new CloudflareProviderError("conflict");
    }
    const connection = relayMachineConnectionSchema.parse({
      hostId: tunnel.hostId,
      hostname: tunnel.hostname,
      tunnelId: tunnel.tunnelId,
      tunnelToken: tunnel.tunnelToken,
      provider: "cloudflare",
    });
    const sealed = envelope.seal(job.enrollmentId, JSON.stringify(connection));
    await registry.transaction(async (client) => {
      const host = await client.query(
        "UPDATE relay_hosts SET ready=TRUE WHERE host_id=$1 AND account_id=$2 AND ingress_provider='cloudflare' AND NOT revoked AND NOT ready",
        [job.hostId, job.accountId]
      );
      if (host.rowCount !== 1) {
        throw new RelayRegistryError("host_not_found");
      }
      const enrollment = await client.query(
        `UPDATE relay_enrollments SET status='approved',credential_envelope=$2,provisioning_attempts=0
       WHERE enrollment_id=$1 AND status='provisioning' AND expires_at>now() AND provisioning_attempts=$3`,
        [job.enrollmentId, sealed, lease.attempts]
      );
      if (enrollment.rowCount !== 1) {
        throw new RelayRegistryError("invalid_enrollment");
      }
    });
  } catch (error) {
    await recordFailure(registry, job, lease.attempts, error);
  }
}
