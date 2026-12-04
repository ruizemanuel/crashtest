// The zoo on eve 1.7.0, for the eve start lab. Its real model is never called: the crashtest overlay always replaces it with a scripted mock.
import { defineAgent } from "eve";

export default defineAgent({
  model: "anthropic/claude-haiku-5.5",
});
