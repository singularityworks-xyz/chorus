export const REMOTE_INGRESS_HEADER = "x-chorus-remote-ingress";

export const REMOTE_INGRESS_PROVIDER = {
  cloudflare: "cloudflare",
  frp: "frp",
} as const;

export type RemoteIngressProvider =
  (typeof REMOTE_INGRESS_PROVIDER)[keyof typeof REMOTE_INGRESS_PROVIDER];

export const PAIRING_RETURN_TARGET_KEY = "chorus:remote:pairing-return-target";
