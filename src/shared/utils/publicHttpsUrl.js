import { isIP } from "node:net";

export function isPublicHttpsUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return !(url.protocol !== "https:" || url.username || url.password || url.port ||
      !host.includes(".") || host === "localhost" || host.endsWith(".local") || isIP(host) ||
      /^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168)\./.test(host));
  } catch { return false; }
}
