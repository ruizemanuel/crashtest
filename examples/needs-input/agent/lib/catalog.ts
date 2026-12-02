// The SKUs the stock service knows. A real agent would ask the service; this demo stands it in with the SHA-256 of
// each SKU, so the code does not reveal a valid one: whoever tests the tool has to ask the inventory team for a SKU.
export const KNOWN_SKU_SHA256: readonly string[] = [
  "05f03c6011d8bdd15cc6f90e4cd49051a122e97c42dc30a0ac19e0683fcb2adf",
  "a59726d4c28b2135a77b1966c922c59c1e7dab99aba774aeeebacf15ceb7a002",
  "f6507b0e6057de272879d9b237eba9794684973f1e84e2ca6f28365edbf336e2",
];
