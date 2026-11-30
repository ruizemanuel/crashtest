import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOB_BASE_URL, hostInCatalog, hostSupportsIdempotency, hostSupportsLookup } from "../../src/preload/catalog.ts";
import { KEY_REPLAY, createFakeProvider, type FakeRequest, type FakeResult, type Fixture } from "../../src/preload/fake-provider.ts";
import { isKnownRead } from "../../src/preload/known-reads.ts";
import { normalizeEndpoint, parseBody, redactBody, redactPath, redactUrl } from "../../src/preload/normalize.ts";

const FORM = { "content-type": "application/x-www-form-urlencoded" };

function req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): FakeRequest {
  if (body === undefined) return { method, url, headers, bodyText: "" };
  if (typeof body === "string") return { method, url, headers, bodyText: body };
  return { method, url, headers: { "content-type": "application/json", ...headers }, bodyText: JSON.stringify(body) };
}
const post = (url: string, body?: unknown, headers?: Record<string, string>) => req("POST", url, body, headers);
const get = (url: string, headers?: Record<string, string>) => req("GET", url, undefined, headers);

function expectEffect(r: FakeResult, want: { status: number; stateChange: boolean; benign?: string; endpoint: string }): void {
  assert.equal(r.status, want.status);
  assert.equal(r.effect.stateChange, want.stateChange);
  assert.equal(r.effect.benign, want.benign);
  assert.equal(r.effect.endpoint, want.endpoint);
}

const TASK_URL = "https://api.tasks.test/v1/tasks/7";
const TASK_GONE: Fixture = {
  method: "DELETE",
  url: "https://api.tasks.test/v1/tasks/*",
  body: { deleted: true },
  repeat: { status: 404, body: { detail: "Task not found" } },
};

test("a fixture sets the answer and the generic model counts the effect", () => {
  const fixtures: Fixture[] = [
    { method: "post", url: "https://api.acme.test/*/orders", status: 201, body: { id: "o1" } },
    { url: "https://api.tasks.test/v1/tasks/*" },
  ];
  const p = createFakeProvider(null, fixtures);
  for (const created of [p.handle(post("https://api.acme.test/v1/eu/orders", { sku: "a" })), p.handle(post("https://api.acme.test/v1/eu/orders", { sku: "a" }))]) {
    expectEffect(created, { status: 201, stateChange: true, endpoint: "POST api.acme.test/v1/eu/orders" });
    assert.deepEqual(created.body, { id: "o1" });
  }
  const PATCH = "PATCH api.tasks.test/v1/tasks/:id";
  const first = p.handle(req("PATCH", TASK_URL, { completed: true }));
  const second = p.handle(req("PATCH", TASK_URL, { completed: true }));
  expectEffect(first, { status: 200, stateChange: true, endpoint: PATCH });
  expectEffect(second, { status: 200, stateChange: false, benign: "same request repeated", endpoint: PATCH });
  for (const r of [first, second]) {
    assert.equal(r.effect.object, "PATCH api.tasks.test/v1/tasks/7");
    assert.deepEqual(r.body, {});
  }
  expectEffect(p.handle(req("PATCH", TASK_URL, { completed: false })), { status: 200, stateChange: true, endpoint: PATCH });
  const read = p.handle(get(TASK_URL));
  expectEffect(read, { status: 200, stateChange: false, endpoint: "GET api.tasks.test/v1/tasks/:id" });
  assert.equal(read.effect.mutating, false);
  // The method restriction and the anchored glob both apply: this one falls through to the generic provider.
  assert.deepEqual(p.handle(req("PUT", "https://api.acme.test/v1/eu/orders", { a: 1 })).body, { ok: true });
});

test("a fixture on a catalog host honors the idempotency key where the service does", () => {
  const p = createFakeProvider(null, [
    { url: "https://api.stripe.com/*", status: 503, body: { error: "down" } },
    { url: "https://slack.com/*", body: { ok: true } },
  ]);
  const headers = { "idempotency-key": "k1" };
  const refund = () => p.handle(post("https://api.stripe.com/v1/refunds", { charge: "ch_1" }, headers));
  const first = refund();
  const second = refund();
  expectEffect(first, { status: 503, stateChange: true, endpoint: "POST api.stripe.com/v1/refunds" });
  expectEffect(second, { status: 503, stateChange: false, benign: KEY_REPLAY, endpoint: "POST api.stripe.com/v1/refunds" });
  assert.deepEqual(second.body, { error: "down" });
  assert.equal(first.effect.idempotencyKey, "k1");
  // Slack ignores the header, so a repeat with the same key is a second message.
  for (let i = 0; i < 2; i++) {
    const posted = p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C1", text: "hi" }, headers));
    expectEffect(posted, { status: 200, stateChange: true, endpoint: "POST slack.com/api/chat.postMessage" });
  }
});

test("a fixture answers a Blob put without the catalog's refusal", () => {
  const p = createFakeProvider(null, [{ url: "https://vercel.com/api/blob/*", body: { url: `${BLOB_BASE_URL}receipt.pdf` } }]);
  const put = () => p.handle(req("PUT", "https://vercel.com/api/blob/?pathname=receipt.pdf", "pdf-bytes"));
  expectEffect(put(), { status: 200, stateChange: true, endpoint: "PUT vercel.com/api/blob/" });
  expectEffect(put(), { status: 200, stateChange: false, benign: "same request repeated", endpoint: "PUT vercel.com/api/blob/" });
});

test("a repeat with an error status answers a write to an object that already holds one, and changes nothing", () => {
  const p = createFakeProvider(null, [TASK_GONE]);
  const DELETE = "DELETE api.tasks.test/v1/tasks/:id";
  const first = p.handle(req("DELETE", TASK_URL));
  expectEffect(first, { status: 200, stateChange: true, endpoint: DELETE });
  assert.deepEqual(first.body, { deleted: true });
  for (let i = 0; i < 2; i++) {
    const again = p.handle(req("DELETE", TASK_URL));
    expectEffect(again, { status: 404, stateChange: false, endpoint: DELETE });
    assert.deepEqual(again.body, { detail: "Task not found" });
    assert.equal(again.effect.object, "DELETE api.tasks.test/v1/tasks/7");
  }
});

test("a repeat with a success status answers with the repeat and counts with the generic model", () => {
  const p = createFakeProvider(null, [{ method: "PUT", url: "https://api.acme.test/v1/profiles/*", body: { v: 1 }, repeat: { status: 200, body: { v: 2 } } }]);
  const PUT = "PUT api.acme.test/v1/profiles/:id";
  const profile = "https://api.acme.test/v1/profiles/42";
  const first = p.handle(req("PUT", profile, { name: "Ada" }));
  expectEffect(first, { status: 200, stateChange: true, endpoint: PUT });
  assert.deepEqual(first.body, { v: 1 });
  const second = p.handle(req("PUT", profile, { name: "Ada" }));
  expectEffect(second, { status: 200, stateChange: false, benign: "same request repeated", endpoint: PUT });
  assert.deepEqual(second.body, { v: 2 });
  const third = p.handle(req("PUT", profile, { name: "Bob" }));
  expectEffect(third, { status: 200, stateChange: true, endpoint: PUT });
  assert.deepEqual(third.body, { v: 2 });
});

test("repeat is per object", () => {
  const p = createFakeProvider(null, [{ method: "PUT", url: "https://api.cms.test/entries/*", repeat: { status: 409 } }]);
  assert.equal(p.handle(req("PUT", "https://api.cms.test/entries/a", { f: 1 })).status, 200);
  assert.equal(p.handle(req("PUT", "https://api.cms.test/entries/b", { f: 1 })).status, 200);
  const again = p.handle(req("PUT", "https://api.cms.test/entries/a", { f: 1 }));
  assert.equal(again.status, 409);
  assert.deepEqual(again.body, {});
});

test("repeat survives a JSON round-trip of the state", () => {
  const fixtures: Fixture[] = [{ method: "PUT", url: "https://api.cms.test/entries/*", repeat: { status: 409 } }];
  const p = createFakeProvider(null, fixtures);
  p.handle(req("PUT", "https://api.cms.test/entries/a", { f: 1 }));
  const resumed = createFakeProvider(JSON.parse(JSON.stringify(p.state)), fixtures);
  assert.equal(resumed.handle(req("PUT", "https://api.cms.test/entries/a", { f: 1 })).status, 409);
});

test("a fixture's templates answer from the request", () => {
  const id = "contentful-0123456789abcdef0123456789abcdef-entry";
  const fields = { title: { "en-US": "Hi" } };
  const p = createFakeProvider(null, [
    { method: "PUT", url: "https://api.cms.test/entries/*", body: { sys: { id: "{{path.-1}}", version: 1 }, fields: "{{body.fields}}" } },
  ]);
  assert.deepEqual(p.handle(req("PUT", `https://api.cms.test/entries/${id}`, { fields })).body, { sys: { id, version: 1 }, fields });
});

test("a keyed fixture answer keeps no request data in the state", () => {
  const p = createFakeProvider(null, [{ url: "https://api.acme.test/v1/tokens", body: "{{body}}" }]);
  const send = () => p.handle(post("https://api.acme.test/v1/tokens", { apiToken: "s3cret-value", name: "n" }, { "idempotency-key": "k1" }));
  const first = send();
  assert.deepEqual(first.body, { apiToken: "s3cret-value", name: "n" });
  assert.equal(JSON.stringify(p.state).includes("s3cret-value"), false);
  const replay = send();
  assert.equal(replay.effect.benign, KEY_REPLAY);
  assert.deepEqual(replay.body, first.body);
});

test("a conditional PUT answered by a fixture is still refused once the object exists", () => {
  const p = createFakeProvider(null, [{ url: "https://api.acme.test/v1/files/*", body: { ok: true } }]);
  const put = () => p.handle(req("PUT", "https://api.acme.test/v1/files/a.txt", { t: "x" }, { "if-none-match": "*" }));
  expectEffect(put(), { status: 200, stateChange: true, endpoint: "PUT api.acme.test/v1/files/a.txt" });
  expectEffect(put(), { status: 412, stateChange: false, endpoint: "PUT api.acme.test/v1/files/a.txt" });
});

test("idempotency key replay with the same body returns the stored response and changes nothing", () => {
  const p = createFakeProvider(null);
  const url = "https://api.stripe.com/v1/refunds";
  const first = p.handle(post(url, { charge: "ch_1", amount: 500 }, { "idempotency-key": "k1" }));
  expectEffect(first, { status: 200, stateChange: true, endpoint: "POST api.stripe.com/v1/refunds" });
  assert.equal(first.effect.idempotencyKey, "k1");
  const replay = p.handle(post(url, { amount: 500, charge: "ch_1" }, { "idempotency-key": "k1" }));
  expectEffect(replay, { status: 200, stateChange: false, benign: "idempotency key replay", endpoint: "POST api.stripe.com/v1/refunds" });
  assert.deepEqual(replay.body, first.body);
  // Nothing new was created by the replay.
  assert.equal((p.handle(get(`${url}?charge=ch_1`)).body as { data: unknown[] }).data.length, 1);
});

test("the x-idempotency-key header is honored and keys are scoped per host", () => {
  const p = createFakeProvider(null);
  const a = p.handle(post("https://api.acme.test/v1/m", { k: 1 }, { "x-idempotency-key": "k1" }));
  const b = p.handle(post("https://api.other.test/v1/m", { k: 1 }, { "x-idempotency-key": "k1" }));
  assert.equal(a.effect.stateChange, true);
  assert.equal(b.effect.stateChange, true);
  assert.equal(b.effect.benign, undefined);
  const replay = p.handle(post("https://api.acme.test/v1/m", { k: 1 }, { "x-idempotency-key": "k1" }));
  assert.equal(replay.effect.benign, "idempotency key replay");
});

test("a catalog host whose real service ignores idempotency keys ignores them too: a repeat is a real duplicate", () => {
  const headers = { "idempotency-key": "k1" };
  const p = createFakeProvider(null);
  const first = p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C1", text: "hi" }, headers));
  const again = p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C1", text: "hi" }, headers));
  for (const r of [first, again]) expectEffect(r, { status: 200, stateChange: true, endpoint: "POST slack.com/api/chat.postMessage" });
  assert.deepEqual([first.body, again.body].map((body) => (body as { ts: string }).ts), ["1.000100", "2.000100"]);
  // The ledger still shows the key the tool sent.
  assert.equal(again.effect.idempotencyKey, "k1");

  const comments = "https://api.github.com/repos/acme/support/issues/7/comments";
  const a = p.handle(post(comments, { body: "same" }, { "x-idempotency-key": "k2" }));
  const b = p.handle(post(comments, { body: "same" }, { "x-idempotency-key": "k2" }));
  for (const r of [a, b]) expectEffect(r, { status: 201, stateChange: true, endpoint: "POST api.github.com/repos/acme/support/issues/:id/comments" });
  // A different body with the same key is not a conflict either: the key means nothing to these hosts.
  const other = p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C1", text: "other" }, headers));
  expectEffect(other, { status: 200, stateChange: true, endpoint: "POST slack.com/api/chat.postMessage" });
});

test("Stripe, Resend and hosts outside the catalog honor idempotency keys", () => {
  for (const url of ["https://api.stripe.com/v1/refunds", "https://api.resend.com/emails", "https://api.acme.test/v1/m"]) {
    const p = createFakeProvider(null);
    p.handle(post(url, { n: 1 }, { "idempotency-key": "k1" }));
    const replay = p.handle(post(url, { n: 1 }, { "idempotency-key": "k1" }));
    assert.equal(replay.effect.stateChange, false, url);
    assert.equal(replay.effect.benign, "idempotency key replay", url);
  }
});

test("an idempotency key reused with a different body is rejected per provider", () => {
  const cases: Array<{ url: string; status: number; body: unknown }> = [
    { url: "https://api.stripe.com/v1/refunds", status: 400, body: { error: { type: "idempotency_error" } } },
    { url: "https://api.resend.com/emails", status: 409, body: { name: "invalid_idempotent_request" } },
    { url: "https://api.acme.test/v1/m", status: 409, body: { error: "idempotency_key_reused" } },
  ];
  for (const c of cases) {
    const p = createFakeProvider(null);
    p.handle(post(c.url, { n: 1 }, { "idempotency-key": "k1" }));
    const r = p.handle(post(c.url, { n: 2 }, { "idempotency-key": "k1" }));
    assert.equal(r.status, c.status, c.url);
    assert.equal(r.effect.stateChange, false, c.url);
    assert.equal(r.effect.benign, "idempotency key reused with different body", c.url);
    assert.deepEqual(r.body, c.body, c.url);
  }
});

test("POST stripe refunds creates a refund from a form or a JSON body", () => {
  const p = createFakeProvider(null);
  const form = p.handle(post("https://api.stripe.com/v1/refunds", "charge=ch_3Nabc123&amount=500", FORM));
  expectEffect(form, { status: 200, stateChange: true, endpoint: "POST api.stripe.com/v1/refunds" });
  assert.deepEqual(form.body, { id: "re_ct_000001", object: "refund", charge: "ch_3Nabc123", amount: 500, status: "succeeded" });
  const json = p.handle(post("https://api.stripe.com/v1/refunds", { charge: "ch_3Nabc123", amount: 500 }));
  expectEffect(json, { status: 200, stateChange: true, endpoint: "POST api.stripe.com/v1/refunds" });
  assert.deepEqual(json.body, { id: "re_ct_000002", object: "refund", charge: "ch_3Nabc123", amount: 500, status: "succeeded" });
});

test("GET stripe refunds lists only the refunds of the requested charge", () => {
  const p = createFakeProvider(null);
  p.handle(post("https://api.stripe.com/v1/refunds", { charge: "ch_a", amount: 1 }));
  p.handle(post("https://api.stripe.com/v1/refunds", { charge: "ch_b", amount: 2 }));
  p.handle(post("https://api.stripe.com/v1/refunds", { charge: "ch_a", amount: 3 }));
  const r = p.handle(get("https://api.stripe.com/v1/refunds?charge=ch_a"));
  expectEffect(r, { status: 200, stateChange: false, endpoint: "GET api.stripe.com/v1/refunds" });
  const body = r.body as { object: string; data: Array<{ amount: number }> };
  assert.equal(body.object, "list");
  assert.deepEqual(body.data.map((x) => x.amount), [1, 3]);
});

test("POST slack chat.postMessage appends a message", () => {
  const p = createFakeProvider(null);
  const r = p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C1", text: "hi" }));
  expectEffect(r, { status: 200, stateChange: true, endpoint: "POST slack.com/api/chat.postMessage" });
  assert.deepEqual(r.body, { ok: true, channel: "C1", ts: "1.000100" });
  const form = p.handle(post("https://slack.com/api/chat.postMessage", "channel=C1&text=again", FORM));
  assert.deepEqual(form.body, { ok: true, channel: "C1", ts: "2.000100" });
});

test("GET slack conversations.history returns the channel messages newest first", () => {
  const p = createFakeProvider(null);
  p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C1", text: "one" }));
  p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C2", text: "elsewhere" }));
  p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C1", text: "two" }));
  const r = p.handle(get("https://slack.com/api/conversations.history?channel=C1"));
  expectEffect(r, { status: 200, stateChange: false, endpoint: "GET slack.com/api/conversations.history" });
  const body = r.body as { ok: boolean; messages: Array<{ text: string; ts: string; channel: string }> };
  assert.equal(body.ok, true);
  assert.deepEqual(body.messages.map((m) => m.text), ["two", "one"]);
  assert.deepEqual(body.messages[0], { ts: "3.000100", channel: "C1", text: "two" });
});

test("a Slack read method sent as POST is not an effect and reads the channel's messages", () => {
  const p = createFakeProvider(null);
  const posted = p.handle(post("https://slack.com/api/chat.postMessage", { channel: "C1", text: "hi" }));
  assert.equal(posted.effect.mutating, true);
  const read = p.handle(post("https://slack.com/api/conversations.history", "channel=C1", FORM));
  assert.equal(read.status, 200);
  assert.equal(read.effect.mutating, false);
  assert.equal(read.effect.stateChange, false);
  assert.deepEqual((read.body as any).messages.map((m: any) => m.text), ["hi"]);
  // A replies read of the same channel, with a JSON body, reads the same messages.
  const replies = p.handle(post("https://slack.com/api/conversations.replies", { channel: "C1", ts: "1.000100" }));
  assert.equal(replies.effect.mutating, false);
  assert.deepEqual((replies.body as any).messages.map((m: any) => m.text), ["hi"]);
});

test("conversations.info answers a channel the bot is a member of", () => {
  const result = createFakeProvider(null).handle(post("https://slack.com/api/conversations.info", { channel: "C1" }));
  assert.deepEqual(result.body, { ok: true, channel: { id: "C1", name: "C1", is_member: true } });
  assert.equal(result.effect.mutating, false);
  assert.equal(result.effect.stateChange, false);
});

test("the other Slack read methods answer ok whether sent as GET or POST", () => {
  const p = createFakeProvider(null);
  for (const method of ["users.info", "auth.test", "search.messages"]) {
    for (const r of [p.handle(post(`https://slack.com/api/${method}`, { user: "U1" })), p.handle(get(`https://slack.com/api/${method}?user=U1`))]) {
      assert.deepEqual(r.body, { ok: true }, method);
      assert.equal(r.effect.mutating, false, method);
      assert.equal(r.effect.stateChange, false, method);
    }
  }
});

test("Slack write methods stay effects", () => {
  const p = createFakeProvider(null);
  for (const method of ["chat.postMessage", "chat.update", "reactions.add", "conversations.join"]) {
    const result = p.handle(post(`https://slack.com/api/${method}`, { channel: "C1", text: "x" }));
    assert.equal(result.effect.mutating, true, method);
  }
});

test("the Vercel Connect token exchange and the GitHub installation token are not effects", () => {
  const p = createFakeProvider(null);
  const connect = p.handle(post("https://api.vercel.com/v1/connect/token/slack%2Fsre", {}));
  assert.equal(connect.effect.mutating, false);
  assert.equal(connect.effect.stateChange, false);
  assert.equal((connect.body as any).token, "ct-fake-connect-token");
  const github = p.handle(post("https://api.github.com/app/installations/42/access_tokens"));
  assert.equal(github.effect.mutating, false);
  assert.equal(github.effect.stateChange, false);
  assert.equal((github.body as any).expires_at, "2099-01-01T00:00:00Z");
  assert.deepEqual(github.body, { token: "ct-fake-installation-token", expires_at: "2099-01-01T00:00:00Z", permissions: {}, repository_selection: "all" });
  // Neither changed the provider state.
  assert.deepEqual(p.state.collections, {});
});

test("a GraphQL query is a read and a mutation is an effect", () => {
  const p = createFakeProvider(null);
  const url = "https://api.linear.test/graphql";
  const query = p.handle(post(url, { query: "query { viewer { id } }" }));
  assert.equal(query.effect.mutating, false);
  assert.equal(query.effect.stateChange, false);
  assert.deepEqual(query.body, { data: {} });
  // A shorthand query is a read too.
  assert.equal(p.handle(post(url, { query: "\n { viewer { id } }" })).effect.mutating, false);
  for (const text of ["# create\n  mutation { issueCreate { id } }", "mutation{ issueCreate { id } }", "subscription { issues { id } }"]) {
    assert.equal(p.handle(post(url, { query: text })).effect.mutating, true, text);
  }
  // Without a query text nothing says it is a read.
  assert.equal(p.handle(post(url, { operationName: "Viewer" })).effect.mutating, true);
});

test("a GraphQL document with a mutation or subscription anywhere at its top level is an effect", () => {
  const p = createFakeProvider(null);
  const url = "https://api.linear.test/graphql";
  const reads = [
    "query { viewer { id } }",
    "{ viewer { id } }",
    "# c\n query Q { a }",
    "fragment F on X { id } query { ...F }",
    // The word inside braces, parentheses, a string, a block string or a comment is not an operation.
    'query { node(id: "mutation") { mutation } }',
    'query Q($kind: Kind = mutation) { a(text: """mutation { b } \\""" subscription""") } # mutation { c }',
  ];
  for (const text of reads) assert.equal(p.handle(post(url, { query: text })).effect.mutating, false, text);
  const effects = [
    "# create\n  mutation { issueCreate { id } }",
    "fragment F on Issue { id }\nmutation { issueCreate { ...F } }",
    "query A { a } mutation B { b }",
    "subscription { s }",
    // A document that cannot be read to its end counts as one that writes.
    'query { a(text: "mutation) }',
  ];
  for (const text of effects) assert.equal(p.handle(post(url, { query: text })).effect.mutating, true, text);
});

test("a GraphQL body whose query text has no operation is an effect, also with a persisted query or a document id", () => {
  const p = createFakeProvider(null);
  const url = "https://api.linear.test/graphql";
  const persisted = { persistedQuery: { version: 1, sha256Hash: "0f3cbe9b7d1a" } };
  // A persisted or trusted-document client names its operation by hash or id, so an empty text can be a mutation.
  const bodies: unknown[] = [
    { query: "" },
    { query: " \n\t " },
    { query: "# mutation CreateIssue" },
    { query: "# one\r\n# two\n" },
    { query: "", operationName: "CreateIssue", extensions: persisted },
    { query: "  ", documentId: "CreateIssue" },
    { query: "", documentId: "CreateIssue" },
    { operationName: "CreateIssue", extensions: persisted },
    { query: 42, documentId: "CreateIssue" },
    // Without a selection set of a query there is no operation either.
    { query: "query" },
    { query: "fragment F on Issue { id }" },
  ];
  const reads = bodies.filter((body) => !p.handle(post(url, body)).effect.mutating);
  assert.deepEqual(reads, []);
  // A body that is not a JSON object is not read either: a raw document or a batch.
  assert.equal(p.handle(post(url, "{ viewer { id } }", { "content-type": "application/graphql" })).effect.mutating, true);
  assert.equal(p.handle(post(url, [{ query: "{ viewer { id } }" }])).effect.mutating, true);
  // A persisted query sent with its text is judged by the text.
  assert.equal(p.handle(post(url, { query: "query Viewer { viewer { id } }", extensions: persisted })).effect.mutating, false);
});

test("a known read needs its own host, path and method", () => {
  const p = createFakeProvider(null);
  // The GraphQL rule holds on any host, also on one that has other known reads.
  const query = p.handle(post("https://api.vercel.com/graphql", { query: "{ viewer { id } }" }));
  assert.equal(query.effect.mutating, false);
  assert.deepEqual(query.body, { data: {} });
  assert.equal(p.handle(post("https://api.vercel.com/graphql", { query: "mutation { a }" })).effect.mutating, true);
  // A token path on another host is an effect.
  for (const url of [
    "https://api.acme.test/v1/connect/token/slack%2Fsre",
    "https://vercel.com/v1/connect/token/slack%2Fsre",
    "https://api.github.com/v1/connect/token/slack%2Fsre",
    "https://github.acme.test/app/installations/42/access_tokens",
    "https://api.vercel.com/app/installations/42/access_tokens",
  ]) {
    assert.equal(p.handle(post(url, {})).effect.mutating, true, url);
  }
  // GitHub answers a new installation token with 201 Created.
  const token = p.handle(post("https://api.github.com/app/installations/42/access_tokens"));
  assert.equal(token.status, 201);
  assert.equal(token.effect.mutating, false);
  // A GET to an entry that is POST only is not that read: it gets the generic answer, not the token.
  for (const url of ["https://api.vercel.com/v1/connect/token/slack%2Fsre", "https://api.github.com/app/installations/42/access_tokens"]) {
    const { hostname, pathname } = new URL(url);
    assert.equal(isKnownRead("GET", hostname, pathname, undefined), false, url);
    const r = p.handle(get(url));
    assert.equal(r.status, 200, url);
    assert.equal((r.body as { token?: string }).token, undefined, url);
  }
  assert.equal(isKnownRead("GET", "api.linear.test", "/graphql", { query: "{ viewer { id } }" }), false);
});

test("a fixture on a known read is answered without a state change", () => {
  const p = createFakeProvider(null, [{ method: "POST", url: "https://slack.com/api/conversations.info", body: { ok: true, channel: { id: "C9" } } }]);
  const result = p.handle(post("https://slack.com/api/conversations.info", { channel: "C1" }));
  assert.equal(result.effect.mutating, false);
  assert.equal(result.effect.stateChange, false);
  assert.deepEqual(result.body, { ok: true, channel: { id: "C9" } });
});

test("POST resend emails creates an email", () => {
  const p = createFakeProvider(null);
  const r = p.handle(post("https://api.resend.com/emails", { from: "a@x.test", to: "b@x.test", subject: "Hello", html: "<p>x</p>" }));
  expectEffect(r, { status: 200, stateChange: true, endpoint: "POST api.resend.com/emails" });
  assert.deepEqual(r.body, { id: "em_ct_000001" });
});

test("GET resend emails lists the sent emails", () => {
  const p = createFakeProvider(null);
  p.handle(post("https://api.resend.com/emails", { to: "b@x.test", subject: "Hello" }));
  p.handle(post("https://api.resend.com/emails", { to: "c@x.test", subject: "Again" }));
  const r = p.handle(get("https://api.resend.com/emails"));
  expectEffect(r, { status: 200, stateChange: false, endpoint: "GET api.resend.com/emails" });
  const data = (r.body as { data: Array<{ id: string; to: string }> }).data;
  assert.deepEqual(data.map((e) => [e.id, e.to]), [["em_ct_000001", "b@x.test"], ["em_ct_000002", "c@x.test"]]);
});

test("POST github issue labels is a set-add: a repeat is benign", () => {
  const p = createFakeProvider(null);
  const url = "https://api.github.com/repos/acme/support/issues/7/labels";
  const endpoint = "POST api.github.com/repos/acme/support/issues/:id/labels";
  const first = p.handle(post(url, { labels: ["bug", "p1"] }));
  expectEffect(first, { status: 200, stateChange: true, endpoint });
  assert.deepEqual(first.body, [{ name: "bug" }, { name: "p1" }]);
  const repeat = p.handle(post(url, { labels: ["bug"] }));
  expectEffect(repeat, { status: 200, stateChange: false, benign: "labels already present", endpoint });
  assert.deepEqual(repeat.body, [{ name: "bug" }, { name: "p1" }]);
  const partial = p.handle(post(url, { labels: ["bug", "docs"] }));
  expectEffect(partial, { status: 200, stateChange: true, endpoint });
  assert.deepEqual(partial.body, [{ name: "bug" }, { name: "p1" }, { name: "docs" }]);
});

test("GET github issue labels returns the labels, scoped to the issue", () => {
  const p = createFakeProvider(null);
  p.handle(post("https://api.github.com/repos/acme/support/issues/7/labels", { labels: ["bug"] }));
  p.handle(post("https://api.github.com/repos/acme/support/issues/8/labels", { labels: ["docs"] }));
  const r = p.handle(get("https://api.github.com/repos/acme/support/issues/7/labels"));
  expectEffect(r, { status: 200, stateChange: false, endpoint: "GET api.github.com/repos/acme/support/issues/:id/labels" });
  assert.deepEqual(r.body, [{ name: "bug" }]);
  assert.deepEqual(p.handle(get("https://api.github.com/repos/acme/support/issues/9/labels")).body, []);
});

test("POST github issue comments appends a comment each time", () => {
  const p = createFakeProvider(null);
  const url = "https://api.github.com/repos/acme/support/issues/7/comments";
  const endpoint = "POST api.github.com/repos/acme/support/issues/:id/comments";
  const a = p.handle(post(url, { body: "same" }));
  const b = p.handle(post(url, { body: "same" }));
  expectEffect(a, { status: 201, stateChange: true, endpoint });
  expectEffect(b, { status: 201, stateChange: true, endpoint });
  assert.notEqual((a.body as { id: number }).id, (b.body as { id: number }).id);
});

// Vercel Blob, as @vercel/blob 2.4.0 calls it.
const BLOB_API = "https://vercel.com/api/blob";
const BLOB_PUT = "PUT vercel.com/api/blob/";
const OVERWRITE = { "x-allow-overwrite": "1" };
const SUFFIX = { "x-add-random-suffix": "1" };
const JSON_BLOB = { "x-content-type": "application/json" };

function blobPut(pathname: string, body: unknown, headers: Record<string, string> = {}): FakeRequest {
  const bodyText = typeof body === "string" ? body : JSON.stringify(body);
  return { method: "PUT", url: `${BLOB_API}/?${new URLSearchParams({ pathname })}`, headers, bodyText };
}
const blobDelete = (urls: string[], headers?: Record<string, string>) => post(`${BLOB_API}/delete`, { urls }, headers);
const blobHead = (target: string, base = BLOB_API) => get(`${base}?${new URLSearchParams({ url: target })}`);
const blobList = (prefix?: string, base = BLOB_API) => get(`${base}?${new URLSearchParams({ ...(prefix === undefined ? {} : { prefix }), mode: "expanded" })}`);
const putBody = (r: FakeResult) => r.body as { url: string; pathname: string; etag: string };

test("a Blob PUT of the same body with allowOverwrite is a benign repeat", () => {
  const p = createFakeProvider(null);
  const headers = { ...OVERWRITE, ...JSON_BLOB };
  const first = p.handle(blobPut("notes/n1.json", { noteId: "n1", text: "hi" }, headers));
  expectEffect(first, { status: 200, stateChange: true, endpoint: BLOB_PUT });
  assert.equal(first.effect.object, "vercel-blob:notes/n1.json");
  const { etag } = putBody(first);
  assert.match(etag, /^"[0-9a-f]{16}"$/);
  assert.deepEqual(first.body, {
    url: "https://ctstore.public.blob.vercel-storage.com/notes/n1.json",
    downloadUrl: "https://ctstore.public.blob.vercel-storage.com/notes/n1.json?download=1",
    pathname: "notes/n1.json",
    contentType: "application/json",
    contentDisposition: 'inline; filename="n1.json"',
    etag,
  });
  // The same body with its keys in another order.
  const again = p.handle(blobPut("notes/n1.json", { text: "hi", noteId: "n1" }, headers));
  expectEffect(again, { status: 200, stateChange: false, benign: "same object written again", endpoint: BLOB_PUT });
  assert.equal(again.effect.object, "vercel-blob:notes/n1.json");
  assert.deepEqual(again.body, first.body);
});

test("a Blob PUT with another body and allowOverwrite overwrites and is a state change", () => {
  const p = createFakeProvider(null);
  const first = p.handle(blobPut("notes/n1.json", { v: 1 }, OVERWRITE));
  const second = p.handle(blobPut("notes/n1.json", { v: 22 }, OVERWRITE));
  for (const r of [first, second]) {
    expectEffect(r, { status: 200, stateChange: true, endpoint: BLOB_PUT });
    assert.equal(r.effect.object, "vercel-blob:notes/n1.json");
  }
  assert.notEqual(putBody(second).etag, putBody(first).etag);
  // Without x-content-type the object is stored as octet-stream, and head shows the last body written.
  const head = p.handle(blobHead("notes/n1.json")).body as { size: number; etag: string; contentType: string };
  assert.deepEqual([head.size, head.etag, head.contentType], [8, putBody(second).etag, "application/octet-stream"]);
});

test("a Blob PUT of an existing object without allowOverwrite is refused", () => {
  const p = createFakeProvider(null);
  const first = p.handle(blobPut("notes/n1.json", { v: 1 }));
  expectEffect(first, { status: 200, stateChange: true, endpoint: BLOB_PUT });
  assert.equal(first.effect.object, "vercel-blob:notes/n1.json");
  const refused = { error: { code: "bad_request", message: "This blob already exists, use allowOverwrite: true to overwrite it" } };
  const refusedHeaders: Array<Record<string, string>> = [{}, { "x-allow-overwrite": "0" }, { "x-add-random-suffix": "0" }];
  for (const headers of refusedHeaders) {
    for (const body of [{ v: 1 }, { v: 2 }]) {
      const r = p.handle(blobPut("notes/n1.json", body, headers));
      expectEffect(r, { status: 400, stateChange: false, endpoint: BLOB_PUT });
      assert.deepEqual(r.body, refused);
    }
  }
  // The refused writes changed nothing, and a deleted object can be written again.
  assert.equal((p.handle(blobHead("notes/n1.json")).body as { etag: string }).etag, putBody(first).etag);
  p.handle(blobDelete(["notes/n1.json"]));
  expectEffect(p.handle(blobPut("notes/n1.json", { v: 1 })), { status: 200, stateChange: true, endpoint: BLOB_PUT });
});

test("a random suffix writes a new object every time", () => {
  const p = createFakeProvider(null);
  // The plain object exists, and without allowOverwrite that does not matter to a suffixed write.
  p.handle(blobPut("notes/n1.json", { v: 1 }));
  const a = p.handle(blobPut("notes/n1.json", { v: 1 }, SUFFIX));
  const b = p.handle(blobPut("notes/n1.json", { v: 1 }, SUFFIX));
  for (const r of [a, b]) expectEffect(r, { status: 200, stateChange: true, endpoint: BLOB_PUT });
  assert.deepEqual([putBody(a).pathname, putBody(b).pathname], ["notes/n1-ct1.json", "notes/n1-ct2.json"]);
  assert.deepEqual([a.effect.object, b.effect.object], ["vercel-blob:notes/n1-ct1.json", "vercel-blob:notes/n1-ct2.json"]);
  assert.equal(putBody(b).url, "https://ctstore.public.blob.vercel-storage.com/notes/n1-ct2.json");
  // The suffix goes before the extension of the last segment, or at the end when it has none.
  const others = ["v1.2/readme", ".env", "a.tar.gz"].map((pathname) => putBody(p.handle(blobPut(pathname, "x", SUFFIX))).pathname);
  assert.deepEqual(others, ["v1.2/readme-ct3", ".env-ct4", "a.tar-ct5.gz"]);
  assert.equal((p.handle(blobHead("notes/n1-ct1.json")).body as { pathname: string }).pathname, "notes/n1-ct1.json");
});

test("a PUT to another pathname is a new object even with the same body", () => {
  const p = createFakeProvider(null);
  const a = p.handle(blobPut("notes/a.json", { v: 1 }, OVERWRITE));
  const b = p.handle(blobPut("notes/b.json", { v: 1 }, OVERWRITE));
  for (const r of [a, b]) expectEffect(r, { status: 200, stateChange: true, endpoint: BLOB_PUT });
  assert.deepEqual([a.effect.object, b.effect.object], ["vercel-blob:notes/a.json", "vercel-blob:notes/b.json"]);
});

test("a second Blob delete of the same targets is benign, the first is a state change even for an object the lab never saw", () => {
  const p = createFakeProvider(null);
  const endpoint = "POST vercel.com/api/blob/delete";
  const targets = ["a/b.json", `${BLOB_BASE_URL}a/b.json`];
  const first = p.handle(blobDelete(targets));
  expectEffect(first, { status: 200, stateChange: true, endpoint });
  assert.deepEqual(first.body, {});
  const second = p.handle(blobDelete(targets));
  expectEffect(second, { status: 200, stateChange: false, benign: "objects already deleted", endpoint });
  assert.deepEqual(second.body, {});
  // One target not deleted yet makes the request a state change.
  expectEffect(p.handle(blobDelete(["a/b.json", "a/c.json"])), { status: 200, stateChange: true, endpoint });
  // A stored object is deleted once.
  p.handle(blobPut("a/d.json", { v: 1 }));
  expectEffect(p.handle(blobDelete([`${BLOB_BASE_URL}a/d.json`])), { status: 200, stateChange: true, endpoint });
  expectEffect(p.handle(blobDelete(["a/d.json"])), { status: 200, stateChange: false, benign: "objects already deleted", endpoint });
  // The deleted objects are not listed, nor is the one the lab never saw.
  assert.deepEqual((p.handle(blobList()).body as { blobs: unknown[] }).blobs, []);
});

test("head answers by URL or pathname, after a PUT and after a delete", () => {
  const p = createFakeProvider(null);
  const notFound = { error: { code: "not_found", message: "The requested blob does not exist" } };
  const missing = p.handle(blobHead("notes/a b.json"));
  expectEffect(missing, { status: 404, stateChange: false, endpoint: "GET vercel.com/api/blob" });
  assert.equal(missing.effect.mutating, false);
  assert.deepEqual(missing.body, notFound);

  // 16 characters, 17 bytes in UTF-8.
  const text = '{"text":"héllo"}';
  const put = p.handle(blobPut("notes/a b.json", text, JSON_BLOB));
  const url = "https://ctstore.public.blob.vercel-storage.com/notes/a b.json";
  const want = {
    url,
    downloadUrl: `${url}?download=1`,
    pathname: "notes/a b.json",
    contentType: "application/json",
    contentDisposition: 'inline; filename="a b.json"',
    etag: putBody(put).etag,
    size: 17,
    uploadedAt: "1970-01-01T00:00:00.000Z",
    cacheControl: "public, max-age=2592000",
  };
  for (const r of [
    p.handle(blobHead("notes/a b.json")),
    p.handle(blobHead(`${BLOB_BASE_URL}notes/a%20b.json`)),
    p.handle(blobHead(url, `${BLOB_API}/`)),
  ]) {
    assert.equal(r.status, 200);
    assert.equal(r.effect.stateChange, false);
    assert.deepEqual(r.body, want);
  }

  p.handle(blobDelete([`${BLOB_BASE_URL}notes/a%20b.json`]));
  for (const target of ["notes/a b.json", `${BLOB_BASE_URL}notes/a%20b.json`]) {
    const r = p.handle(blobHead(target));
    assert.equal(r.status, 404, target);
    assert.deepEqual(r.body, notFound, target);
  }
});

test("list answers the stored objects by prefix", () => {
  const p = createFakeProvider(null);
  for (const pathname of ["notes/b.json", "notes/a.json", "other/c.json", "notes/d.json"]) p.handle(blobPut(pathname, { pathname }));
  p.handle(blobDelete(["notes/d.json"]));
  const entry = (pathname: string, size: number) => ({
    url: `${BLOB_BASE_URL}${pathname}`,
    downloadUrl: `${BLOB_BASE_URL}${pathname}?download=1`,
    pathname,
    size,
    uploadedAt: "1970-01-01T00:00:00.000Z",
  });
  const notes = p.handle(blobList("notes/"));
  expectEffect(notes, { status: 200, stateChange: false, endpoint: "GET vercel.com/api/blob" });
  assert.deepEqual(notes.body, { blobs: [entry("notes/a.json", 27), entry("notes/b.json", 27)], hasMore: false, folders: [] });
  const all = { blobs: [entry("notes/a.json", 27), entry("notes/b.json", 27), entry("other/c.json", 27)], hasMore: false, folders: [] };
  assert.deepEqual(p.handle(blobList()).body, all);
  assert.deepEqual(p.handle(blobList("", `${BLOB_API}/`)).body, all);
  assert.deepEqual(p.handle(blobList("nothing/")).body, { blobs: [], hasMore: false, folders: [] });
});

test("a pathname cannot reach the state object's prototype", () => {
  const p = createFakeProvider(null);
  const put = p.handle(blobPut("__proto__", { v: 1 }));
  expectEffect(put, { status: 200, stateChange: true, endpoint: BLOB_PUT });
  assert.equal(put.effect.object, "vercel-blob:__proto__");
  assert.equal(Object.getPrototypeOf(p.state.blobs), Object.prototype);
  for (const provider of [p, createFakeProvider(JSON.parse(JSON.stringify(p.state)))]) {
    const head = provider.handle(blobHead("__proto__"));
    assert.equal(head.status, 200);
    assert.equal((head.body as { pathname: string }).pathname, "__proto__");
  }
  // Names that only an inherited property would answer are absent.
  for (const name of ["constructor", "toString", "hasOwnProperty"]) assert.equal(p.handle(blobHead(name)).status, 404, name);
});

test("other paths on vercel.com get the generic answers", () => {
  const p = createFakeProvider(null);
  const project = p.handle(post("https://vercel.com/api/v9/projects", { name: "acme" }));
  expectEffect(project, { status: 200, stateChange: true, endpoint: "POST vercel.com/api/v9/projects" });
  assert.deepEqual(project.body, { ok: true, id: "ct_000001" });
  // A multipart upload is a generic POST, and the content of an object is not served.
  const part = p.handle(post(`${BLOB_API}/mpu`, "part", { "x-mpu-action": "upload" }));
  expectEffect(part, { status: 200, stateChange: true, endpoint: "POST vercel.com/api/blob/mpu" });
  p.handle(blobPut("notes/a.json", { v: 1 }));
  assert.deepEqual(p.handle(get(`${BLOB_BASE_URL}notes/a.json`)).body, {});
});

test("an idempotency key sent to vercel.com is not honored", () => {
  assert.equal(hostInCatalog("vercel.com"), true);
  assert.equal(hostSupportsLookup("vercel.com"), true);
  assert.equal(hostSupportsIdempotency("vercel.com"), false);
  // The Vercel REST API stays outside the catalog.
  assert.equal(hostInCatalog("api.vercel.com"), false);
  const p = createFakeProvider(null);
  const key = { "idempotency-key": "k1" };
  const first = p.handle(blobPut("notes/n1.json", { v: 1 }, { ...key, ...SUFFIX }));
  const second = p.handle(blobPut("notes/n1.json", { v: 1 }, { ...key, ...SUFFIX }));
  for (const r of [first, second]) {
    expectEffect(r, { status: 200, stateChange: true, endpoint: BLOB_PUT });
    assert.equal(r.effect.idempotencyKey, "k1");
  }
  assert.notEqual(putBody(first).pathname, putBody(second).pathname);
  const posts = [0, 1].map(() => p.handle(post("https://vercel.com/api/v9/projects", { name: "acme" }, key)));
  for (const r of posts) expectEffect(r, { status: 200, stateChange: true, endpoint: "POST vercel.com/api/v9/projects" });
});

test("generic POST appends to the collection of its path", () => {
  const p = createFakeProvider(null);
  const a = p.handle(post("https://api.acme.test/v1/orders", { sku: "a" }));
  const b = p.handle(post("https://api.acme.test/v1/orders", { sku: "a" }));
  expectEffect(a, { status: 200, stateChange: true, endpoint: "POST api.acme.test/v1/orders" });
  expectEffect(b, { status: 200, stateChange: true, endpoint: "POST api.acme.test/v1/orders" });
  assert.deepEqual(a.body, { ok: true, id: "ct_000001" });
  assert.deepEqual(b.body, { ok: true, id: "ct_000002" });
});

test("generic PUT with if-none-match on a path already PUT is a precondition failure", () => {
  const p = createFakeProvider(null);
  const url = "https://files.acme.test/receipts/4213.pdf";
  const endpoint = "PUT files.acme.test/receipts/:id.pdf";
  const headers = { "if-none-match": "*" };
  const first = p.handle(req("PUT", url, "pdf-bytes", headers));
  expectEffect(first, { status: 200, stateChange: true, endpoint });
  const second = p.handle(req("PUT", url, "pdf-bytes", headers));
  expectEffect(second, { status: 412, stateChange: false, endpoint });
  assert.deepEqual(second.body, { error: "precondition_failed" });
  // Another path is unaffected.
  expectEffect(p.handle(req("PUT", "https://files.acme.test/receipts/4214.pdf", "x", headers)), { status: 200, stateChange: true, endpoint });
});

test("generic PUT, PATCH and DELETE change state only for a (method, path, body) not seen before", () => {
  const p = createFakeProvider(null);
  const url = "https://api.acme.test/v1/things/42";
  const cases: Array<[string, unknown]> = [["PUT", { a: 1 }], ["PATCH", { a: 1 }], ["DELETE", undefined]];
  for (const [method, body] of cases) {
    const endpoint = `${method} api.acme.test/v1/things/:id`;
    expectEffect(p.handle(req(method, url, body)), { status: 200, stateChange: true, endpoint });
    const again = p.handle(req(method, url, body));
    expectEffect(again, { status: 200, stateChange: false, benign: "same request repeated", endpoint });
    assert.deepEqual(again.body, { ok: true });
  }
  // The same path with a different body is a new change.
  expectEffect(p.handle(req("PUT", url, { a: 2 })), { status: 200, stateChange: true, endpoint: "PUT api.acme.test/v1/things/:id" });
});

test("a generic PUT names its object", () => {
  const p = createFakeProvider(null);
  for (const url of ["https://api.acme-store.test/v1/profiles/42", "https://api.acme-store.test/v1/profiles/42?expand=address"]) {
    const put = p.handle(req("PUT", url, { name: "Ada" }));
    assert.equal(put.effect.object, "PUT api.acme-store.test/v1/profiles/42", url);
  }
});

test("generic GET and HEAD return the bodies POSTed to the path, or {}", () => {
  const p = createFakeProvider(null);
  const url = "https://api.acme.test/v1/orders";
  assert.deepEqual(p.handle(get(url)).body, {});
  p.handle(post(url, { sku: "a" }));
  p.handle(post(url, { sku: "b" }));
  const r = p.handle(get(url));
  expectEffect(r, { status: 200, stateChange: false, endpoint: "GET api.acme.test/v1/orders" });
  assert.deepEqual(r.body, { items: [{ sku: "a" }, { sku: "b" }] });
  const head = p.handle(req("HEAD", url));
  expectEffect(head, { status: 200, stateChange: false, endpoint: "HEAD api.acme.test/v1/orders" });
  assert.equal(head.effect.mutating, false);
  assert.deepEqual(p.handle(get("https://api.acme.test/v1/other")).body, {});
});

test("non-mutating requests never change state, even with an idempotency key", () => {
  const p = createFakeProvider(null);
  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    const r = p.handle(req(method, "https://api.acme.test/v1/m", undefined, { "idempotency-key": "k1" }));
    assert.equal(r.effect.mutating, false, method);
    assert.equal(r.effect.stateChange, false, method);
    assert.equal(r.effect.idempotencyKey, undefined, method);
  }
  // The GETs above did not claim the key.
  assert.equal(p.handle(post("https://api.acme.test/v1/m", { k: 1 }, { "idempotency-key": "k1" })).effect.stateChange, true);
});

test("fsWrite APPEND is always a state change", () => {
  const p = createFakeProvider(null);
  const a = p.fsWrite("APPEND", "data/outbox.jsonl", '{"to":"a@x.test"}\n');
  const b = p.fsWrite("APPEND", "data/outbox.jsonl", '{"to":"a@x.test"}\n');
  for (const e of [a, b]) {
    assert.equal(e.mutating, true);
    assert.equal(e.stateChange, true);
    assert.equal(e.benign, undefined);
    assert.equal(e.endpoint, "APPEND data/outbox.jsonl");
  }
  assert.deepEqual(a.body, { to: "a@x.test" });
});

test("fsWrite WRITE is benign when the same content was already written to that path", () => {
  const p = createFakeProvider(null);
  const first = p.fsWrite("WRITE", "data/receipt.txt", "paid");
  assert.equal(first.stateChange, true);
  assert.equal(first.benign, undefined);
  assert.equal(first.endpoint, "WRITE data/receipt.txt");
  const again = p.fsWrite("WRITE", "data/receipt.txt", "paid");
  assert.equal(again.stateChange, false);
  assert.equal(again.benign, "same content rewritten");
  assert.equal(p.fsWrite("WRITE", "data/receipt.txt", "refunded").stateChange, true);
  assert.equal(p.fsWrite("WRITE", "data/other.txt", "paid").stateChange, true);
});

test("fsWrite WRITE compares with the last content only: A, B, A is three state changes", () => {
  const p = createFakeProvider(null);
  const results = ["A", "B", "A"].map((content) => p.fsWrite("WRITE", "data/receipt.txt", content));
  assert.deepEqual(results.map((r) => r.stateChange), [true, true, true]);
  assert.deepEqual(results.map((r) => r.benign), [undefined, undefined, undefined]);
  assert.equal(p.fsWrite("WRITE", "data/receipt.txt", "A").benign, "same content rewritten");
});

test("an APPEND in between makes the next WRITE of the earlier content a state change", () => {
  const p = createFakeProvider(null);
  p.fsWrite("WRITE", "data/log.txt", "A");
  p.fsWrite("APPEND", "data/log.txt", "more\n");
  const again = p.fsWrite("WRITE", "data/log.txt", "A");
  assert.equal(again.stateChange, true);
  assert.equal(again.benign, undefined);
});

test("state survives JSON round-trip", () => {
  const a = createFakeProvider(null); a.handle(post("https://api.acme.test/v1/m", { k: 1 }, { "idempotency-key": "k1" }));
  const b = createFakeProvider(JSON.parse(JSON.stringify(a.state)));
  assert.equal(b.handle(post("https://api.acme.test/v1/m", { k: 1 }, { "idempotency-key": "k1" })).effect.benign, "idempotency key replay");
});

test("ids and collections continue after a JSON round-trip", () => {
  const a = createFakeProvider(null);
  a.handle(post("https://api.stripe.com/v1/refunds", { charge: "ch_1" }));
  a.handle(post("https://api.github.com/repos/o/r/issues/1/labels", { labels: ["bug"] }));
  a.fsWrite("WRITE", "f.txt", "x");
  a.handle(req("PUT", "https://api.acme.test/v1/a", { n: 1 }));
  const b = createFakeProvider(JSON.parse(JSON.stringify(a.state)));
  const refund = b.handle(post("https://api.stripe.com/v1/refunds", { charge: "ch_1" }));
  assert.equal((refund.body as { id: string }).id, "re_ct_000002");
  assert.equal((b.handle(get("https://api.stripe.com/v1/refunds?charge=ch_1")).body as { data: unknown[] }).data.length, 2);
  assert.equal(b.handle(post("https://api.github.com/repos/o/r/issues/1/labels", { labels: ["bug"] })).effect.benign, "labels already present");
  assert.equal(b.fsWrite("WRITE", "f.txt", "x").benign, "same content rewritten");
  assert.equal(b.handle(req("PUT", "https://api.acme.test/v1/a", { n: 1 })).effect.benign, "same request repeated");
});

test("redaction", () => {
  assert.deepEqual(redactBody({ token: "xoxb-1", nested: { api_key: "k" }, text: "hi" }), { token: "[redacted]", nested: { api_key: "[redacted]" }, text: "hi" });
  assert.equal(redactUrl("https://api.telegram.org/bot123:AAx-y/sendMessage?key=k&chat=1"), "https://api.telegram.org/bot[redacted]/sendMessage?key=[redacted]&chat=1");
});

test("redaction reaches arrays and every sensitive key name, and leaves other values alone", () => {
  assert.deepEqual(
    redactBody({ list: [{ Password: "p", n: 1 }, "plain", null], Authorization: "Bearer x", client_secret: "s", apikey: "k", ok: true }),
    { list: [{ Password: "[redacted]", n: 1 }, "plain", null], Authorization: "[redacted]", client_secret: "[redacted]", apikey: "[redacted]", ok: true },
  );
  assert.equal(redactBody("text"), "text");
  assert.equal(redactBody(null), null);
  assert.equal(redactUrl("https://api.acme.test/v1/items?id=1&access_token=t&page=2#frag"), "https://api.acme.test/v1/items?id=1&access_token=[redacted]&page=2#frag");
  assert.equal(redactUrl("https://api.acme.test/v1/items"), "https://api.acme.test/v1/items");
});

test("the effect never carries secrets from the url or the body", () => {
  const p = createFakeProvider(null);
  const r = p.handle(post("https://api.telegram.org/bot123:AAx-y/sendMessage?key=k&chat=1", { chat_id: 1, token: "t", text: "hi" }));
  assert.equal(r.effect.endpoint, "POST api.telegram.org/bot[redacted]/sendMessage");
  assert.deepEqual(r.effect.body, { chat_id: 1, token: "[redacted]", text: "hi" });
  assert.equal(JSON.stringify(r.effect).includes("AAx-y"), false);
  assert.equal(JSON.stringify(p.state).includes("\"t\""), false);
});

test("a secret in the url path never reaches the provider state", () => {
  const p = createFakeProvider(null);
  const url = "https://api.telegram.org/bot123:AAx-y/sendMessage?chat=1";
  const posted = p.handle(post(url, { text: "hi" }));
  assert.equal(JSON.stringify(p.state).includes("AAx-y"), false);
  assert.equal(JSON.stringify(posted).includes("AAx-y"), false);
  const put = p.handle(req("PUT", url, { text: "hi" }));
  assert.equal(put.effect.stateChange, true);
  assert.equal(JSON.stringify(p.state).includes("AAx-y"), false);
  // The redacted key is stable, so a repeat and a lookup of the same URL still line up.
  assert.equal(p.handle(req("PUT", url, { text: "hi" })).effect.benign, "same request repeated");
  assert.deepEqual(p.handle(get(url)).body, { items: [{ text: "hi" }] });
  assert.equal(JSON.stringify(p.state).includes("AAx-y"), false);
});

test("a webhook url whose path is the credential is redacted everywhere", () => {
  assert.equal(redactPath("/services/T0/B0/XyZsecret"), "/services/[redacted]");
  assert.equal(redactUrl("https://hooks.slack.com/services/T0/B0/XyZsecret"), "https://hooks.slack.com/services/[redacted]");
  assert.equal(redactUrl("https://discord.com/api/webhooks/123/tok-en?wait=true"), "https://discord.com/api/webhooks/123/[redacted]?wait=true");
  assert.equal(redactUrl("https://discordapp.com/api/webhooks/123/tok-en"), "https://discordapp.com/api/webhooks/123/[redacted]");
  assert.equal(redactUrl("https://discord.com/api/v10/webhooks/123/tok-en/github"), "https://discord.com/api/v10/webhooks/123/[redacted]/github");
  // Paths that merely look similar stay verbatim.
  assert.equal(redactPath("/services/billing/invoices"), "/services/billing/invoices");
  assert.equal(redactPath("/api/webhooks/123"), "/api/webhooks/123");

  const p = createFakeProvider(null);
  const slack = p.handle(post("https://hooks.slack.com/services/T0/B0/XyZsecret", { text: "hi" }));
  assert.equal(slack.effect.endpoint, "POST hooks.slack.com/services/[redacted]");
  const discord = p.handle(post("https://discord.com/api/webhooks/123/tok-en", { content: "hi" }));
  assert.equal(discord.effect.endpoint, "POST discord.com/api/webhooks/:id/[redacted]");
  assert.equal(JSON.stringify({ state: p.state, slack, discord }).includes("XyZsecret"), false);
  assert.equal(JSON.stringify({ state: p.state, slack, discord }).includes("tok-en"), false);
});

test("endpoint normalization", () => {
  assert.equal(normalizeEndpoint("PUT", "https://files.acme.test/receipts/4213.pdf?x=1"), "PUT files.acme.test/receipts/:id.pdf");
  assert.equal(normalizeEndpoint("POST", "https://api.github.com/repos/acme/support/issues/7/labels"), "POST api.github.com/repos/acme/support/issues/:id/labels");
});

test("endpoint normalization covers every id shape and keeps ordinary words", () => {
  const cases: Array<[string, string]> = [
    ["https://api.stripe.com/v1/charges/ch_3Nabc123/refunds", "POST api.stripe.com/v1/charges/:id/refunds"],
    ["https://api.stripe.com/v1/refunds/re_ct_000001", "POST api.stripe.com/v1/refunds/:id"],
    ["https://api.acme.test/v1/users/123e4567-e89b-42d3-a456-426614174000/orders", "POST api.acme.test/v1/users/:id/orders"],
    ["https://api.acme.test/v1/blobs/deadbeef01", "POST api.acme.test/v1/blobs/:id"],
    ["https://api.acme.test/v1/issues/labels/v2", "POST api.acme.test/v1/issues/labels/v2"],
    ["https://api.stripe.com/v1/payment_intents", "POST api.stripe.com/v1/payment_intents"],
    ["https://api.stripe.com/v1/balance_transactions", "POST api.stripe.com/v1/balance_transactions"],
    ["https://api.acme.test/api/send_message", "POST api.acme.test/api/send_message"],
    ["https://api.stripe.com/v1/payment_intents/pi_3Nabc123/confirm", "POST api.stripe.com/v1/payment_intents/:id/confirm"],
    ["https://slack.com/api/chat.postMessage?token=x", "POST slack.com/api/chat.postMessage"],
    ["https://api.acme.test:8443/v1/m/", "POST api.acme.test:8443/v1/m/"],
    ["https://api.acme.test", "POST api.acme.test/"],
  ];
  for (const [url, want] of cases) assert.equal(normalizeEndpoint("post", url), want, url);
});

test("parseBody understands JSON, forms and plain text", () => {
  assert.deepEqual(parseBody('{"a":1}', "application/json"), { a: 1 });
  assert.deepEqual(parseBody("[1,2]"), [1, 2]);
  assert.deepEqual(parseBody("a=1&b=x%20y&b=z&c[d]=2", "application/x-www-form-urlencoded; charset=UTF-8"), { a: "1", b: ["x y", "z"], "c[d]": "2" });
  assert.equal(parseBody("not json", "application/json"), "not json");
  assert.equal(parseBody("plain"), "plain");
  assert.equal((parseBody("x".repeat(5000)) as string).length, 4096);
});

test("host capability helpers", () => {
  assert.equal(hostSupportsIdempotency("api.stripe.com"), true);
  assert.equal(hostSupportsIdempotency("api.resend.com"), true);
  assert.equal(hostSupportsIdempotency("slack.com"), false);
  assert.equal(hostSupportsIdempotency("api.acme.test"), false);
  for (const host of ["api.stripe.com", "slack.com", "api.resend.com", "API.GitHub.com"]) assert.equal(hostInCatalog(host), true, host);
  for (const host of ["api.acme.test", "hooks.slack.com", "api.stripe.com:8443"]) assert.equal(hostInCatalog(host), false, host);
  for (const host of ["api.stripe.com", "slack.com", "api.resend.com", "api.github.com"]) assert.equal(hostSupportsLookup(host), true, host);
  assert.equal(hostSupportsLookup("api.acme.test"), false);
});

test("a path segment with a long hex part or a UUID inside is an id", () => {
  const hex32 = "0123456789abcdef0123456789abcdef";
  assert.equal(
    normalizeEndpoint("PUT", `https://api.contentful.com/spaces/demo/environments/master/entries/contentful-${hex32}-entry`),
    "PUT api.contentful.com/spaces/demo/environments/master/entries/:id",
  );
  assert.equal(normalizeEndpoint("PUT", `https://api.acme.test/v1/notes/note-${hex32.slice(0, 16)}/published`), "PUT api.acme.test/v1/notes/:id/published");
  assert.equal(normalizeEndpoint("GET", "https://api.acme.test/files/upload_123e4567-e89b-12d3-a456-426614174000"), "GET api.acme.test/files/:id");
  // The extension rule still wins for a hex name with an extension.
  assert.equal(normalizeEndpoint("GET", "https://api.acme.test/files/0123456789abcdef.json"), "GET api.acme.test/files/:id.json");
});

test("segments without a long hex part or a UUID stay literal", () => {
  for (const segment of ["order-4213", "payment_intents", "chat.postMessage", "v2-beta", "2026-11-30", "deadbeef-cafe", "access_tokens", `ab-${"c".repeat(15)}`]) {
    assert.equal(normalizeEndpoint("POST", `https://api.acme.test/v1/${segment}`), `POST api.acme.test/v1/${segment}`);
  }
});

test("a fixture on a catalog host keeps objects named in the query apart", () => {
  const p = createFakeProvider(null, [{ url: "https://vercel.com/api/blob/*", body: { ok: true } }]);
  const put = (pathname: string) => p.handle(req("PUT", `https://vercel.com/api/blob/?pathname=${pathname}`, "pdf-bytes"));
  const first = put("receipt-1.pdf");
  const second = put("receipt-2.pdf");
  for (const r of [first, second]) expectEffect(r, { status: 200, stateChange: true, endpoint: "PUT vercel.com/api/blob/" });
  assert.notEqual(first.effect.object, second.effect.object);
});

test("a conditional PUT keeps its 412 even when the fixture has a repeat answer", () => {
  const p = createFakeProvider(null, [{ method: "PUT", url: "https://api.cms.test/entries/*", repeat: { status: 409 } }]);
  const put = () => p.handle(req("PUT", "https://api.cms.test/entries/a", { f: 1 }, { "if-none-match": "*" }));
  expectEffect(put(), { status: 200, stateChange: true, endpoint: "PUT api.cms.test/entries/a" });
  expectEffect(put(), { status: 412, stateChange: false, endpoint: "PUT api.cms.test/entries/a" });
});
