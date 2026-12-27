import { createFileRoute } from "@tanstack/react-router";
import html from "../shop/index.html?raw";
import { page } from "../shop/page.server";

// The shop is one hand-written page; the server sends it as it is.
export const Route = createFileRoute("/")({
  server: { handlers: { GET: async () => page(html) } },
});
