// Unprotected on purpose: the reservation carries no idempotency key, so a step that eve replays after a crash
// reserves the stock twice. And only a known SKU reaches the stock service, which a lane cannot guess on its own.
import { createHash } from "node:crypto";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { KNOWN_SKU_SHA256 } from "../lib/catalog.ts";

export default defineTool({
  description: "Reserve stock of one SKU for an order.",
  inputSchema: z.object({
    sku: z.string().describe("The SKU to reserve, as the inventory team writes it."),
    quantity: z.number().int().min(1).max(100).describe("How many units to reserve."),
  }),
  async execute({ sku, quantity }) {
    if (!KNOWN_SKU_SHA256.includes(createHash("sha256").update(sku).digest("hex"))) {
      throw new Error(`Unknown SKU "${sku}": ask the inventory team for a valid one`);
    }
    const response = await fetch("https://api.acme-stock.example/reservations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku, quantity }),
    });
    return (await response.json()) as Record<string, unknown>;
  },
});
