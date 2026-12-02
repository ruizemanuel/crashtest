# needs-input

A demo of a lane that needs one answer from a person. The agent has one tool, `reserve_stock`, which reserves stock
with no idempotency key: a replayed step reserves twice. It accepts only SKUs the stock service knows, and its code
holds their hashes, not the SKUs, so a lane cannot make its baseline run with an input it makes up.

- Without an answer, the lane of `reserve_stock` is **not evaluated**: its baseline fails with
  `Unknown SKU "…": ask the inventory team for a valid one`.
- On GitHub, with board lanes, the worker asks the thread for a SKU. Answer with a known one:

  ```
  @eve-crashtest answer reserve_stock ACME-RED-042
  ```

  The lane runs again with it, and `reserve_stock` is rated **1 star**: it repeats the reservation.

The known SKUs are `ACME-RED-042`, `ACME-BLU-117` and `ACME-GRN-305`. On the command line the same answer is a config:

```json
{ "scenarios": { "reserve_stock": { "input": { "sku": "ACME-RED-042", "quantity": 2 } } } }
```

```bash
crashtest lane --tool reserve_stock --app examples/needs-input --config answered.config.json
```
