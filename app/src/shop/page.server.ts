/** Send one of the shop's own HTML pages. The hosting adds its own frame-ancestors rule. */
export function page(html: string, extra: Record<string, string> = {}) {
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
      "content-security-policy":
        "default-src 'self'; script-src 'self' 'unsafe-inline'; " +
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
        "font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' data: blob:; " +
        "base-uri 'none'; form-action 'self'; object-src 'none'",
      "referrer-policy": "strict-origin-when-cross-origin",
      "x-content-type-options": "nosniff",
      ...extra,
    },
  });
}
