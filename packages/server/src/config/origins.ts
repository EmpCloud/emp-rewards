export function isAllowedOrigin(origin: string | undefined, environment: string, configured: string): boolean {
  if (!origin) return true;
  let url: URL;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin || url.username || url.password) return false;
  if (configured.split(",").map((value) => value.trim()).includes(origin)) return true;
  if (url.protocol === "https:" && (url.hostname === "empcloud.com" || url.hostname.endsWith(".empcloud.com"))) return true;
  if (environment !== "development") return false;
  if (configured === "*") return true;
  return (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) ||
    (url.protocol === "https:" && url.hostname.endsWith(".ngrok-free.dev"));
}
