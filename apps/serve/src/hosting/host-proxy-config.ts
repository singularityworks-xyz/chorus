import {
  hostIdSchema,
  REMOTE_INGRESS_HEADER,
  type RemoteIngressProvider,
  relayHttpsOriginSchema,
} from "@chorus/contracts";

const HOSTNAME = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

export function createHostProxyConfig(options: {
  accountOrigin?: string;
  hostname: string;
  hostId: string;
  servePort: number;
  webPort: number;
  httpsPort: number;
  acmePort: number;
  ingressProvider?: RemoteIngressProvider;
}): string {
  hostIdSchema.parse(options.hostId);
  if (!HOSTNAME.test(options.hostname)) {
    throw new Error("invalid public host name");
  }
  const ports = [
    options.servePort,
    options.webPort,
    options.httpsPort,
    options.acmePort,
  ];
  if (
    ports.some(
      (port) => !Number.isInteger(port) || port < 1 || port > 65_535
    ) ||
    new Set(ports).size !== ports.length
  ) {
    throw new Error("host listener ports must be distinct valid ports");
  }
  const cloudflareManaged = options.ingressProvider === "cloudflare";
  const pairingUrl = cloudflareManaged
    ? new URL("/pair", relayHttpsOriginSchema.parse(options.accountOrigin))
    : null;
  const siteAddress = cloudflareManaged
    ? `http://${options.hostname}`
    : `https://${options.hostname}`;
  const fallbackSite = cloudflareManaged
    ? `http:// {
  bind 127.0.0.1
  respond 421
}

`
    : `http://${options.hostname} {
  bind 127.0.0.1
  respond 404
}

`;
  const tlsIssuer = cloudflareManaged
    ? ""
    : `  tls {
    issuer acme {
      disable_tlsalpn_challenge
    }
  }
`;
  const serveMatcher = cloudflareManaged
    ? "@serve path /ws /auth/* /voice/*"
    : "@serve path /ws /auth/* /voice/* /health";
  const managedIngressHeader = cloudflareManaged
    ? `header_up X-Forwarded-Host ${options.hostname}
      header_up X-Forwarded-Proto https
      header_up ${REMOTE_INGRESS_HEADER} cloudflare`
    : `header_up -${REMOTE_INGRESS_HEADER}`;
  return `{
  admin off
  # Enforce denials before redirects and terminal proxy handles.
  order respond before redir
  persist_config off
  grace_period 2s
  http_port ${options.acmePort}
  https_port ${options.httpsPort}
  default_bind 127.0.0.1
  auto_https disable_redirects
  servers {
    protocols h1 h2
    strict_sni_host on
    max_header_size 32KB
  }
}

${fallbackSite}${siteAddress} {
  bind 127.0.0.1
${tlsIssuer}  header {
    Strict-Transport-Security "max-age=31536000"
    X-Content-Type-Options nosniff
    Referrer-Policy no-referrer
    -Server
  }
${
  cloudflareManaged
    ? `  @dynamic not path /_next/static/*
  header @dynamic >Cache-Control "no-store"
  @wrong_authority not header Host ${options.hostname}
  respond @wrong_authority 421
  @blocked_managed_routes path /auth/login /api/auth/login /hosting/remote* /api/hosting/remote* /health /auth/login/* /api/auth/login/* /health/*
  respond @blocked_managed_routes 404
  @remote_sign_in {
    method GET HEAD
    path /login /login/
  }
  redir @remote_sign_in ${JSON.stringify(pairingUrl?.href)} 302
`
    : ""
}  @foreign_origin {
    header Origin *
    not header Origin https://${options.hostname}
  }
  respond @foreign_origin 403
  @bootstrap path /auth/local-session /auth/local-session/* /api/auth/local-session /api/auth/local-session/*
  respond @bootstrap 403
  handle /auth/relay-probe {
    header Content-Type application/json
    header Cache-Control no-store
    respond ${JSON.stringify(JSON.stringify({ hostId: options.hostId }))} 200
  }
${serveMatcher}
  handle @serve {
    reverse_proxy 127.0.0.1:${options.servePort} {
      ${managedIngressHeader}
    }
  }
  handle {
    reverse_proxy 127.0.0.1:${options.webPort} {
      ${managedIngressHeader}
    }
  }
}
`;
}
