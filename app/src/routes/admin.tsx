import { createFileRoute } from "@tanstack/react-router";
import html from "../shop/admin.html?raw";
import { page } from "../shop/page.server";

// Holds no data itself: orders and pictures come from /api/admin/* after login.
export const Route = createFileRoute("/admin")({
  server: {
    handlers: {
      GET: async () =>
        page(html, { "x-robots-tag": "noindex", "referrer-policy": "no-referrer" }),
    },
  },
});
