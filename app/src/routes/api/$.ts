import { createFileRoute } from "@tanstack/react-router";
import { bindings } from "../../lib/bindings.server";
import { handleApi } from "../../shop/api.server";

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: {
      GET: async ({ request }) => handleApi(request, bindings()),
      POST: async ({ request }) => handleApi(request, bindings()),
    },
  },
});
