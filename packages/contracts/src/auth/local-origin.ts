const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/;

export const LOCAL_PROVIDER_ORIGIN_HEADER = "x-chorus-local-provider-origin";

export function isLocalHttpOrigin(origin: string | null): origin is string {
  if (!(origin && URL.canParse(origin))) {
    return false;
  }
  const url = new URL(origin);
  return (
    url.origin === origin &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    (url.hostname === "localhost" ||
      url.hostname === "[::1]" ||
      LOOPBACK_IPV4.test(url.hostname))
  );
}
