import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { Node, Project, SyntaxKind } from "ts-morph";
import { applyLedgerGuard, applyUpstreamKey, type CodemodResult } from "../../src/fix/codemod.ts";
import { templatePath } from "../../src/paths.ts";
import type { ToolInfo } from "../../src/types.ts";
import { installFakeFormatter } from "./fake-formatter.ts";

const HELPER = "agent/lib/crashtest-idempotency.generated.ts";
const HELPER_TEXT = readFileSync(templatePath("idempotency.ts"), "utf8");
const IDENTITY = ["to", "orderId"];

const NOTIFY = `import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Send an order notification to a customer.",
  inputSchema: z.object({ to: z.string(), orderId: z.string(), text: z.string() }),
  async execute(input, ctx) {
    const response = await fetch("https://api.acme-notify.test/v1/messages", {
      method: "POST",
      body: JSON.stringify({ ...input, turnId: ctx.session.turn.id }),
    });
    return (await response.json()) as Record<string, unknown>;
  },
});
`;

const NOTIFY_GUARDED = `import { defineTool } from "eve/tools";
import { z } from "zod";
import { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated";

export default defineTool({
  description: "Send an order notification to a customer.",
  inputSchema: z.object({ to: z.string(), orderId: z.string(), text: z.string() }),
  async execute(input, ctx) {
    return once(opKey(ctx, { orderId: input.orderId, to: input.to }), defaultStore(), async () => {
      const response = await fetch("https://api.acme-notify.test/v1/messages", {
        method: "POST",
        body: JSON.stringify({ ...input, turnId: ctx.session.turn.id }),
      });
      return (await response.json()) as Record<string, unknown>;
    });
  },
});
`;

const RESEND = `import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Email an order confirmation.",
  inputSchema: z.object({ to: z.string(), orderId: z.string(), text: z.string() }),
  async execute(input, ctx) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": ctx.callId },
      body: JSON.stringify({ from: "shop@acme.test", to: input.to, subject: \`Order \${input.orderId}\`, text: input.text }),
    });
    return (await response.json()) as Record<string, unknown>;
  },
});
`;

const RESEND_KEYED = `import { defineTool } from "eve/tools";
import { z } from "zod";
import { opKey } from "../lib/crashtest-idempotency.generated";

export default defineTool({
  description: "Email an order confirmation.",
  inputSchema: z.object({ to: z.string(), orderId: z.string(), text: z.string() }),
  async execute(input, ctx) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": opKey(ctx, { orderId: input.orderId, to: input.to }) },
      body: JSON.stringify({ from: "shop@acme.test", to: input.to, subject: \`Order \${input.orderId}\`, text: input.text }),
    });
    return (await response.json()) as Record<string, unknown>;
  },
});
`;

/** A tool file around an `execute` member, so each test states only the part it cares about. */
function toolSource(execute: string, imports = ""): string {
  return `import { defineTool } from "eve/tools";
import { z } from "zod";
${imports}
export default defineTool({
  description: "Send an order notification to a customer.",
  inputSchema: z.object({ to: z.string(), orderId: z.string(), text: z.string() }),
${execute}
});
`;
}

/** `orderId` is a parameter, and a block around the fetch declares another `orderId`. */
const SHADOWED_ORDER_ID = toolSource(`  async execute({ to, orderId }, ctx) {
    if (to) {
      const orderId = "other";
      await fetch("https://api.stripe.com/v1/refunds", { method: "POST", body: orderId });
    }
    return { done: true };
  },`);

function tempApp(t: TestContext, files: Record<string, string>): string {
  const app = mkdtempSync(join(tmpdir(), "ct-codemod-"));
  t.after(() => rmSync(app, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) put(app, rel, content);
  return app;
}

function put(app: string, rel: string, content: string): void {
  const file = join(app, ...rel.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function read(app: string, rel: string): string {
  return readFileSync(join(app, ...rel.split("/")), "utf8");
}

function tool(name: string): ToolInfo {
  return { name, file: `agent/tools/${name}.ts`, inputSchema: null };
}

function syntaxErrors(text: string): string[] {
  const project = new Project({ useInMemoryFileSystem: true });
  project.createSourceFile("/tool.ts", text);
  return project.getProgram().getSyntacticDiagnostics().map((d) => JSON.stringify(d.getMessageText()));
}

/** Checks an applied result against the disk and returns the new text of the tool file. */
function appliedText(app: string, result: CodemodResult, rel: string, before: string): string {
  assert.equal(result.applied, true, result.reason);
  assert.equal(result.reason, undefined);
  const entry = result.files.find((f) => f.path === rel);
  assert.ok(entry, `${rel} is not in the result`);
  assert.equal(entry.before, before);
  assert.equal(entry.after, read(app, rel));
  assert.deepEqual(syntaxErrors(entry.after), []);
  return entry.after;
}

test("ledger-guard wraps a method's body in once() keyed on the identity fields of an input parameter", (t) => {
  const app = tempApp(t, { "agent/tools/notify.ts": NOTIFY });

  const result = applyLedgerGuard(app, tool("notify"), IDENTITY);

  const after = appliedText(app, result, "agent/tools/notify.ts", NOTIFY);
  assert.ok(after.includes("return once(opKey(ctx, { orderId: input.orderId, to: input.to }), defaultStore(), async () => {"));
  assert.equal(after, NOTIFY_GUARDED);
  assert.deepEqual(result.files, [
    { path: "agent/tools/notify.ts", before: NOTIFY, after: NOTIFY_GUARDED },
    { path: HELPER, before: null, after: HELPER_TEXT },
  ]);
  assert.equal(read(app, HELPER), HELPER_TEXT);
});

test("ledger-guard extends a destructured input and adds the context parameter of an arrow function", (t) => {
  const source = toolSource(`  execute: async ({ to, text }) => {
    await fetch("https://api.acme-notify.test/v1/messages", { method: "POST", body: JSON.stringify({ to, text }) });
    return { sent: true };
  },`);
  const app = tempApp(t, { "agent/tools/notify.ts": source });

  const result = applyLedgerGuard(app, tool("notify"), IDENTITY);

  assert.equal(
    appliedText(app, result, "agent/tools/notify.ts", source),
    toolSource(
      `  execute: ({ to, text, orderId }, ctx) => once(opKey(ctx, { orderId, to }), defaultStore(), async () => {
    await fetch("https://api.acme-notify.test/v1/messages", { method: "POST", body: JSON.stringify({ to, text }) });
    return { sent: true };
  }),`,
      `import { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated";\n`,
    ),
  );
});

test("ledger-guard writes an arrow as an expression body without async", (t) => {
  const statements = `
    const response = await fetch("https://api.acme-notify.test/v1/messages", { method: "POST", body: JSON.stringify(input) });
    return (await response.json()) as Record<string, unknown>;
  `;
  const block = toolSource(`  execute: async (input, ctx) => {${statements}},`);
  const bare = toolSource(`  execute: async input => {${statements}},`);
  const app = tempApp(t, { "agent/tools/block.ts": block, "agent/tools/bare.ts": bare });
  const imports = `import { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated";\n`;

  const after = appliedText(app, applyLedgerGuard(app, tool("block"), IDENTITY), "agent/tools/block.ts", block);
  assert.equal(
    after,
    toolSource(`  execute: (input, ctx) => once(opKey(ctx, { orderId: input.orderId, to: input.to }), defaultStore(), async () => {${statements}}),`, imports),
  );
  assert.ok(!after.includes("async (input, ctx)"));
  assert.equal(
    appliedText(app, applyLedgerGuard(app, tool("bare"), IDENTITY), "agent/tools/bare.ts", bare),
    toolSource(`  execute: (input, ctx) => once(opKey(ctx, { orderId: input.orderId, to: input.to }), defaultStore(), async () => {${statements}}),`, imports),
  );
});

test("upstream-key sorts the fields of the key", (t) => {
  const source = toolSource(`  async execute(input, ctx) {
    await fetch("https://api.stripe.com/v1/refunds", { method: "POST" });
    return { done: true };
  },`);
  const app = tempApp(t, { "agent/tools/refund.ts": source });

  const after = appliedText(app, applyUpstreamKey(app, tool("refund"), ["chargeId", "amount"]), "agent/tools/refund.ts", source);

  assert.ok(after.includes(`"Idempotency-Key": opKey(ctx, { amount: input.amount, chargeId: input.chargeId })`), after);
});

test("ledger-guard wraps an expression body and keeps multi-line template literals as they are", (t) => {
  const arrow = toolSource(`  execute: async (input, ctx) => fetch("https://api.acme-notify.test/v1/messages", { method: "POST" }),`);
  const method = toolSource(`  async execute(input) {
    const text = \`Order \${input.orderId}
shipped\`;
    return { text };
  },`);
  const app = tempApp(t, { "agent/tools/arrow.ts": arrow, "agent/tools/method.ts": method });
  const imports = `import { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated";\n`;

  assert.equal(
    appliedText(app, applyLedgerGuard(app, tool("arrow"), ["orderId"]), "agent/tools/arrow.ts", arrow),
    toolSource(
      `  execute: (input, ctx) => once(opKey(ctx, { orderId: input.orderId }), defaultStore(), async () => (fetch("https://api.acme-notify.test/v1/messages", { method: "POST" }))),`,
      imports,
    ),
  );
  assert.equal(
    appliedText(app, applyLedgerGuard(app, tool("method"), ["orderId"]), "agent/tools/method.ts", method),
    toolSource(
      `  async execute(input, ctx) {
    return once(opKey(ctx, { orderId: input.orderId }), defaultStore(), async () => {
      const text = \`Order \${input.orderId}
shipped\`;
      return { text };
    });
  },`,
      imports,
    ),
  );
});

test("ledger-guard keeps the meaning of a destructured input it extends", (t) => {
  // A name the body already uses gets an alias, and a field a rest element collects is read from it.
  const shadowed = toolSource(`  async execute({ to }, ctx) {
    const orderId = "local";
    return { to, orderId };
  },`);
  const rest = toolSource(`  async execute({ to, ...rest }, ctx) {
    return { to, rest };
  },`);
  const app = tempApp(t, { "agent/tools/shadowed.ts": shadowed, "agent/tools/rest.ts": rest });
  const imports = `import { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated";\n`;

  assert.equal(
    appliedText(app, applyLedgerGuard(app, tool("shadowed"), IDENTITY), "agent/tools/shadowed.ts", shadowed),
    toolSource(
      `  async execute({ to, orderId: orderId2 }, ctx) {
    return once(opKey(ctx, { orderId: orderId2, to }), defaultStore(), async () => {
      const orderId = "local";
      return { to, orderId };
    });
  },`,
      imports,
    ),
  );
  assert.equal(
    appliedText(app, applyLedgerGuard(app, tool("rest"), IDENTITY), "agent/tools/rest.ts", rest),
    toolSource(
      `  async execute({ to, ...rest }, ctx) {
    return once(opKey(ctx, { orderId: rest.orderId, to }), defaultStore(), async () => {
      return { to, rest };
    });
  },`,
      imports,
    ),
  );
});

test("ledger-guard follows the .ts extension style, the line endings and the byte order mark of the file", (t) => {
  const withExtension = NOTIFY.replace(`import { z } from "zod";\n`, `import { z } from "zod";\nimport { audit } from "../lib/audit.ts";\n`);
  const bom = String.fromCharCode(0xfeff);
  const windows = `${bom}${NOTIFY.replaceAll("\n", "\r\n")}`;
  const app = tempApp(t, { "agent/tools/ext.ts": withExtension, "agent/tools/windows.ts": windows });

  const ext = appliedText(app, applyLedgerGuard(app, tool("ext"), IDENTITY), "agent/tools/ext.ts", withExtension);
  assert.ok(ext.includes(`import { audit } from "../lib/audit.ts";\nimport { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated.ts";\n`));

  const result = applyLedgerGuard(app, tool("windows"), IDENTITY);
  assert.equal(appliedText(app, result, "agent/tools/windows.ts", windows), `${bom}${NOTIFY_GUARDED.replaceAll("\n", "\r\n")}`);
});

test("ledger-guard applied a second time reports that the tool is already guarded and writes nothing", (t) => {
  const app = tempApp(t, { "agent/tools/notify.ts": NOTIFY });
  applyLedgerGuard(app, tool("notify"), IDENTITY);

  const again = applyLedgerGuard(app, tool("notify"), IDENTITY);

  assert.deepEqual(again, { applied: false, reason: "already guarded", files: [] });
  assert.equal(read(app, "agent/tools/notify.ts"), NOTIFY_GUARDED);
});

test("the helper file is created once and never overwritten", (t) => {
  const app = tempApp(t, { "agent/tools/a.ts": NOTIFY, "agent/tools/b.ts": RESEND });

  const first = applyLedgerGuard(app, tool("a"), IDENTITY);
  const second = applyUpstreamKey(app, tool("b"), IDENTITY);

  assert.deepEqual(
    first.files.map((f) => [f.path, f.before]),
    [
      ["agent/tools/a.ts", NOTIFY],
      [HELPER, null],
    ],
  );
  assert.deepEqual(
    second.files.map((f) => f.path),
    ["agent/tools/b.ts"],
  );
  assert.equal(read(app, HELPER), HELPER_TEXT);

  const edited = `${HELPER_TEXT}// edited by the user\n`;
  const own = tempApp(t, { "agent/tools/a.ts": NOTIFY, [HELPER]: edited });
  const result = applyLedgerGuard(own, tool("a"), IDENTITY);
  assert.deepEqual(
    result.files.map((f) => f.path),
    ["agent/tools/a.ts"],
  );
  assert.equal(read(own, HELPER), edited);
});

/** Where an earlier version of fix put the helper. */
const OLD_HELPER = "agent/lib/crashtest-idempotency.ts";

test("an app with the helper under its old name keeps using it", (t) => {
  const app = tempApp(t, { "agent/tools/notify.ts": NOTIFY, [OLD_HELPER]: HELPER_TEXT });

  const result = applyLedgerGuard(app, tool("notify"), IDENTITY);

  const after = appliedText(app, result, "agent/tools/notify.ts", NOTIFY);
  assert.ok(after.includes(`import { defaultStore, once, opKey } from "../lib/crashtest-idempotency";\n`), after);
  assert.deepEqual(
    result.files.map((f) => f.path),
    ["agent/tools/notify.ts"],
  );
  assert.equal(existsSync(join(app, ...HELPER.split("/"))), false);
});

test("a tool guarded through the old helper name is already guarded", (t) => {
  const guarded = NOTIFY_GUARDED.replace("../lib/crashtest-idempotency.generated", "../lib/crashtest-idempotency");
  const app = tempApp(t, { "agent/tools/notify.ts": guarded, [OLD_HELPER]: HELPER_TEXT });

  assert.deepEqual(applyLedgerGuard(app, tool("notify"), IDENTITY), { applied: false, reason: "already guarded", files: [] });
  assert.equal(read(app, "agent/tools/notify.ts"), guarded);
});

test("upstream-key replaces an Idempotency-Key tied to ctx.callId with an op-key on a Resend fetch", (t) => {
  const app = tempApp(t, { "agent/tools/email.ts": RESEND });

  const result = applyUpstreamKey(app, tool("email"), IDENTITY);

  assert.equal(appliedText(app, result, "agent/tools/email.ts", RESEND), RESEND_KEYED);
  assert.deepEqual(
    result.files.map((f) => [f.path, f.before]),
    [
      ["agent/tools/email.ts", RESEND],
      [HELPER, null],
    ],
  );
});

test("upstream-key replaces an Idempotency-Key written as a computed string name", (t) => {
  const source = RESEND.replace(`"Idempotency-Key": ctx.callId`, `["idempotency-key"]: ctx.callId`);
  const app = tempApp(t, { "agent/tools/email.ts": source });

  const result = applyUpstreamKey(app, tool("email"), IDENTITY);

  assert.equal(appliedText(app, result, "agent/tools/email.ts", source), RESEND_KEYED);
});

test("ledger-guard reads the parameters even when the body declares an identity name again", (t) => {
  // Its key sits at the top of the body, and the original statements move into the function once runs.
  const app = tempApp(t, { "agent/tools/refund.ts": SHADOWED_ORDER_ID });

  const result = applyLedgerGuard(app, tool("refund"), IDENTITY);

  assert.equal(
    appliedText(app, result, "agent/tools/refund.ts", SHADOWED_ORDER_ID),
    toolSource(
      `  async execute({ to, orderId }, ctx) {
    return once(opKey(ctx, { orderId, to }), defaultStore(), async () => {
      if (to) {
        const orderId = "other";
        await fetch("https://api.stripe.com/v1/refunds", { method: "POST", body: orderId });
      }
      return { done: true };
    });
  },`,
      `import { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated";\n`,
    ),
  );
});

/** A tool whose `execute` makes `call` and a fetch to a host without idempotency keys. */
function stripeTool(call: string): string {
  return toolSource(`  async execute({ to, orderId }, ctx) {
    ${call}
    await fetch("https://api.acme-notify.test/v1/messages", { method: "POST" });
    return { done: true };
  },`);
}

test("upstream-key adds the header, the headers or the init a Stripe fetch is missing", (t) => {
  const key = "opKey(ctx, { orderId, to })";
  const cases: Record<string, [before: string, after: string]> = {
    init: [
      `await fetch(\`https://api.stripe.com/v1/refunds\`, { method: "POST" });`,
      `await fetch(\`https://api.stripe.com/v1/refunds\`, { method: "POST", headers: { "Idempotency-Key": ${key} } });`,
    ],
    bare: [
      `await fetch("https://api.stripe.com/v1/customers");`,
      `await fetch("https://api.stripe.com/v1/customers", { headers: { "Idempotency-Key": ${key} } });`,
    ],
    replaced: [
      `await fetch(\`https://api.stripe.com/v1/charges/\${orderId}/capture\`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": to,
      },
    });`,
      `await fetch(\`https://api.stripe.com/v1/charges/\${orderId}/capture\`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "Idempotency-Key": ${key},
      },
    });`,
    ],
    appended: [
      `await fetch("https://api.stripe.com/v1/payouts", {
      headers: {
        accept: "application/json",
      },
    });`,
      `await fetch("https://api.stripe.com/v1/payouts", {
      headers: {
        accept: "application/json",
        "Idempotency-Key": ${key},
      },
    });`,
    ],
  };
  const app = tempApp(t, Object.fromEntries(Object.entries(cases).map(([name, [before]]) => [`agent/tools/${name}.ts`, stripeTool(before)])));

  for (const [name, [before, after]] of Object.entries(cases)) {
    const rel = `agent/tools/${name}.ts`;
    assert.equal(
      appliedText(app, applyUpstreamKey(app, tool(name), IDENTITY), rel, stripeTool(before)),
      stripeTool(after).replace(`import { z } from "zod";\n`, `import { z } from "zod";\nimport { opKey } from "../lib/crashtest-idempotency.generated";\n`),
      name,
    );
  }
});

test("upstream-key keys a single fetch inside if and try blocks", (t) => {
  const execute = (headers: string): string => `  async execute(input, ctx) {
    try {
      if (input.to !== "") {
        const response = await fetch("https://api.resend.com/emails", { method: "POST"${headers} });
        return (await response.json()) as Record<string, unknown>;
      }
    } catch {
      return null;
    }
    return null;
  },`;
  const source = toolSource(execute(""));
  const app = tempApp(t, { "agent/tools/email.ts": source });

  const result = applyUpstreamKey(app, tool("email"), IDENTITY);

  assert.equal(
    appliedText(app, result, "agent/tools/email.ts", source),
    toolSource(
      execute(`, headers: { "Idempotency-Key": opKey(ctx, { orderId: input.orderId, to: input.to }) }`),
      `import { opKey } from "../lib/crashtest-idempotency.generated";\n`,
    ),
  );
});

test("upstream-key keys a fetch inside the function that ledger-guard hands to once", (t) => {
  // That function runs at most once per op-key, so the key is never reused with another body.
  const app = tempApp(t, { "agent/tools/email.ts": RESEND });
  const guarded = applyLedgerGuard(app, tool("email"), IDENTITY).files[0]!.after;

  const result = applyUpstreamKey(app, tool("email"), IDENTITY);

  assert.equal(
    appliedText(app, result, "agent/tools/email.ts", guarded),
    guarded.replace(`"Idempotency-Key": ctx.callId`, `"Idempotency-Key": opKey(ctx, { orderId: input.orderId, to: input.to })`),
  );
});

test("upstream-key then ledger-guard share one helper import", (t) => {
  const app = tempApp(t, { "agent/tools/email.ts": RESEND });

  applyUpstreamKey(app, tool("email"), IDENTITY);
  const result = applyLedgerGuard(app, tool("email"), IDENTITY);

  const after = appliedText(app, result, "agent/tools/email.ts", RESEND_KEYED);
  assert.ok(after.includes(`import { opKey, defaultStore, once } from "../lib/crashtest-idempotency.generated";\n\n`));
  assert.equal(after.match(/crashtest-idempotency/g)?.length, 1);
  assert.deepEqual(applyUpstreamKey(app, tool("email"), IDENTITY), { applied: false, reason: "already guarded", files: [] });
});

// ---------------------------------------------------------------- a wrapped execute

const SCOPE_IMPORT = `import { withScope, withTrace } from "../lib/scope";\n`;
const SORTED_IDENTITY = ["orderId", "to"];
const SORTED_KEY = "opKey(ctx, { orderId: input.orderId, to: input.to })";
const WRAPPED_BODY = `{
    const response = await fetch("https://api.acme-notify.test/v1/messages", { method: "POST", body: JSON.stringify(input) });
    return (await response.json()) as Record<string, unknown>;
  }`;

/** The callees of the calls around the `once(...)` call of a patched file, outermost first. */
function callsAroundOnce(text: string): string[] {
  const sf = new Project({ useInMemoryFileSystem: true }).createSourceFile("/tool.ts", text);
  const guard = sf.getDescendantsOfKind(SyntaxKind.CallExpression).find((call) => call.getExpression().getText() === "once");
  assert.ok(guard, "the patched file has no once() call");
  return guard
    .getAncestors()
    .filter((node) => Node.isCallExpression(node))
    .map((call) => call.getExpression().getText())
    .reverse();
}

test("ledger-guard guards the function passed to a wrapper", (t) => {
  const source = toolSource(`  execute: withScope(async (input, ctx) => ${WRAPPED_BODY}),`, SCOPE_IMPORT);
  const app = tempApp(t, { "agent/tools/wrapped.ts": source });

  const after = appliedText(app, applyLedgerGuard(app, tool("wrapped"), SORTED_IDENTITY), "agent/tools/wrapped.ts", source);

  assert.ok(after.includes(`once(${SORTED_KEY}, defaultStore(), async () => {`), after);
  assert.ok(after.includes("  execute: withScope("), after);
  assert.deepEqual(callsAroundOnce(after), ["defineTool", "withScope"]);
});

test("ledger-guard guards the function passed to a wrapper with options", (t) => {
  const source = toolSource(`  execute: withScope({ space: "a" }, async (input, ctx) => ${WRAPPED_BODY}),`, SCOPE_IMPORT);
  const app = tempApp(t, { "agent/tools/wrapped.ts": source });

  const after = appliedText(app, applyLedgerGuard(app, tool("wrapped"), SORTED_IDENTITY), "agent/tools/wrapped.ts", source);

  assert.ok(after.includes(`once(${SORTED_KEY}, defaultStore(), async () => {`), after);
  assert.ok(after.includes(`  execute: withScope({ space: "a" }, `), after);
  assert.deepEqual(callsAroundOnce(after), ["defineTool", "withScope"]);
});

test("ledger-guard follows nested wrappers", (t) => {
  const source = toolSource(`  execute: withScope(withTrace(async (input, ctx) => ${WRAPPED_BODY})),`, SCOPE_IMPORT);
  const app = tempApp(t, { "agent/tools/wrapped.ts": source });

  const after = appliedText(app, applyLedgerGuard(app, tool("wrapped"), SORTED_IDENTITY), "agent/tools/wrapped.ts", source);

  assert.ok(after.includes(`once(${SORTED_KEY}, defaultStore(), async () => {`), after);
  assert.deepEqual(callsAroundOnce(after), ["defineTool", "withScope", "withTrace"]);
});

test("upstream-key keys the fetch inside a wrapped execute", (t) => {
  const source = toolSource(
    `  execute: withScope(async (input, ctx) => {
    await fetch("https://api.stripe.com/v1/refunds", { method: "POST" });
    return { done: true };
  }),`,
    SCOPE_IMPORT,
  );
  const app = tempApp(t, { "agent/tools/wrapped.ts": source });

  const after = appliedText(app, applyUpstreamKey(app, tool("wrapped"), SORTED_IDENTITY), "agent/tools/wrapped.ts", source);

  assert.equal(
    after,
    source
      .replace(`{ method: "POST" }`, `{ method: "POST", headers: { "Idempotency-Key": ${SORTED_KEY} } }`)
      .replace(SCOPE_IMPORT, `${SCOPE_IMPORT}import { opKey } from "../lib/crashtest-idempotency.generated";\n`),
  );
});

const NOT_APPLIED: { name: string; source: string; codemod: typeof applyLedgerGuard; reason: string }[] = [
  {
    name: "a wrapper with no function to guard",
    source: toolSource(`  execute: withScope(handler),`, `${SCOPE_IMPORT}import { handler } from "../lib/handler";\n`),
    codemod: applyLedgerGuard,
    reason: "execute is wrapped in a call with no function to guard",
  },
  {
    name: "nested wrappers with no function to guard",
    source: toolSource(`  execute: withScope(withTrace(handler)),`, `${SCOPE_IMPORT}import { handler } from "../lib/handler";\n`),
    codemod: applyUpstreamKey,
    reason: "execute is wrapped in a call with no function to guard",
  },
  {
    name: "a wrapper with more than one function",
    source: toolSource(`  execute: withScope(async (i, c) => {\n    return { a: 1 };\n  }, async (i, c) => {\n    return { b: 2 };\n  }),`, SCOPE_IMPORT),
    codemod: applyLedgerGuard,
    reason: "execute is wrapped in a call with more than one function",
  },
  {
    name: "a fetch to a host without idempotency keys",
    source: NOTIFY,
    codemod: applyUpstreamKey,
    reason: "no fetch call to an idempotency-capable host",
  },
  {
    name: "headers that are not an object literal",
    source: RESEND.replace(`headers: { "content-type": "application/json", "Idempotency-Key": ctx.callId },`, "headers: new Headers(),"),
    codemod: applyUpstreamKey,
    reason: "a fetch call to api.resend.com passes headers that are not an object literal",
  },
  {
    name: "headers that spread another object",
    source: RESEND.replace(`"Idempotency-Key": ctx.callId`, "...base"),
    codemod: applyUpstreamKey,
    reason: "a fetch call to api.resend.com spreads its headers, so an Idempotency-Key among them is unknown",
  },
  {
    name: "a header name computed from a variable",
    source: RESEND.replace(`"Idempotency-Key": ctx.callId`, "[KEY_HEADER]: ctx.callId"),
    codemod: applyUpstreamKey,
    reason: "a fetch call to api.resend.com has a computed header name",
  },
  {
    name: "an identity binding declared again in a block around the fetch",
    source: SHADOWED_ORDER_ID,
    codemod: applyUpstreamKey,
    reason: `"orderId" is declared again inside execute, so the key at the fetch call could read another value`,
  },
  {
    name: "a context shadowed by a catch clause around the fetch",
    source: toolSource(`  async execute(input, ctx) {
    try {
      return { done: await Promise.resolve(input.to) };
    } catch (ctx) {
      await fetch("https://api.resend.com/emails", { method: "POST", body: String(ctx) });
      return { done: false };
    }
  },`),
    codemod: applyUpstreamKey,
    reason: `"ctx" is declared again inside execute, so the key at the fetch call could read another value`,
  },
  {
    name: "two fetch calls to idempotency-capable hosts",
    source: toolSource(`  async execute(input, ctx) {
    await fetch("https://api.stripe.com/v1/refunds", { method: "POST" });
    await fetch("https://api.resend.com/emails", { method: "POST" });
    return { done: true };
  },`),
    codemod: applyUpstreamKey,
    reason: "several fetch calls to idempotency-capable hosts share one identity",
  },
  {
    name: "a fetch to an idempotency-capable host in a for-of loop",
    source: toolSource(`  async execute(input, ctx) {
    for (const to of input.to.split(",")) {
      await fetch("https://api.resend.com/emails", { method: "POST", body: JSON.stringify({ to }) });
    }
    return { done: true };
  },`),
    codemod: applyUpstreamKey,
    reason: "fetch call to an idempotency-capable host inside a loop or callback",
  },
  {
    name: "a fetch to an idempotency-capable host in a map callback",
    source: toolSource(`  async execute(input, ctx) {
    const to = input.to.split(",");
    await Promise.all(to.map(async (address) => fetch("https://api.resend.com/emails", { method: "POST", body: address })));
    return { done: true };
  },`),
    codemod: applyUpstreamKey,
    reason: "fetch call to an idempotency-capable host inside a loop or callback",
  },
  {
    name: "a destructured context",
    source: toolSource(`  async execute(input, { session }) {\n    return { session };\n  },`),
    codemod: applyLedgerGuard,
    reason: "execute destructures its context",
  },
  {
    name: "a name imported from elsewhere",
    source: toolSource(`  async execute(input, ctx) {\n    return { ok: true };\n  },`, `import { once } from "node:events";\n`),
    codemod: applyLedgerGuard,
    reason: `"once" is already imported from "node:events"`,
  },
  {
    name: "a name declared in the file",
    source: `${RESEND}function opKey(): string {\n  return "mine";\n}\n`,
    codemod: applyUpstreamKey,
    reason: `"opKey" is already declared in the tool file`,
  },
  {
    name: "a default export that is not a defineTool call",
    source: `export default { description: "Not a tool." };\n`,
    codemod: applyLedgerGuard,
    reason: "the default export is not a defineTool({...}) call",
  },
  {
    name: "a defineTool call without execute",
    source: `import { defineTool } from "eve/tools";\nexport default defineTool({ description: "No execute." });\n`,
    codemod: applyLedgerGuard,
    reason: "defineTool({...}) has no execute member",
  },
  {
    name: "a generator execute",
    source: toolSource(`  async *execute(input, ctx) {\n    yield { ok: true };\n  },`),
    codemod: applyLedgerGuard,
    reason: "execute is a generator",
  },
];

for (const c of NOT_APPLIED) {
  test(`not applied, and nothing written, for ${c.name}`, (t) => {
    const app = tempApp(t, { "agent/tools/x.ts": c.source });

    assert.deepEqual(c.codemod(app, tool("x"), IDENTITY), { applied: false, reason: c.reason, files: [] });
    assert.equal(read(app, "agent/tools/x.ts"), c.source);
    assert.equal(existsSync(join(app, ...HELPER.split("/"))), false);
  });
}

/** The tsconfig of a typed app: with it, a patch is applied only if it adds no type errors. */
const TSCONFIG = `{"compilerOptions":{"strict":true,"noEmit":true,"module":"esnext","moduleResolution":"bundler"},"include":["agent/**/*.ts"]}`;

/** A tool whose input is typed by an interface that lacks `orderId`. */
const TYPED_INPUT = toolSource(`  async execute(input: Input, ctx) {
    return { text: input.text };
  },`, `interface Input { text: string }\n`);

test("ledger-guard refuses a synchronous execute with a declared return type", (t) => {
  const method = toolSource(`  execute(input, ctx): { ok: boolean } {\n    return { ok: true };\n  },`);
  const arrow = toolSource(`  execute: (input, ctx): { ok: boolean } => ({ ok: true }),`);
  const promised = toolSource(`  async execute(input, ctx): Promise<{ ok: boolean }> {\n    return { ok: true };\n  },`);
  const app = tempApp(t, { "agent/tools/method.ts": method, "agent/tools/arrow.ts": arrow, "agent/tools/promised.ts": promised });
  const reason = "execute is synchronous and declares its return type, which the guard would turn into a Promise";

  assert.deepEqual(applyLedgerGuard(app, tool("method"), IDENTITY), { applied: false, reason, files: [] });
  assert.deepEqual(applyLedgerGuard(app, tool("arrow"), IDENTITY), { applied: false, reason, files: [] });
  assert.equal(read(app, "agent/tools/method.ts"), method);
  assert.equal(read(app, "agent/tools/arrow.ts"), arrow);
  assert.equal(existsSync(join(app, ...HELPER.split("/"))), false);

  const after = appliedText(app, applyLedgerGuard(app, tool("promised"), IDENTITY), "agent/tools/promised.ts", promised);
  assert.ok(after.includes(`  async execute(input, ctx): Promise<{ ok: boolean }> {\n    return once(`));
});

test("a field added to a type-annotated input pattern needs the annotation to declare it", (t) => {
  const literal = toolSource(`  async execute({ text }: { text: string; orderId: string }, ctx) {\n    return { text };\n  },`);
  const named = toolSource(`  async execute({ text }: Input, ctx) {\n    return { text };\n  },`, `interface Input { text: string }\n`);
  const app = tempApp(t, { "agent/tools/literal.ts": literal, "agent/tools/named.ts": named });

  assert.deepEqual(applyLedgerGuard(app, tool("named"), ["orderId"]), {
    applied: false,
    reason: `execute's input pattern has a type annotation that does not declare "orderId"`,
    files: [],
  });
  assert.equal(read(app, "agent/tools/named.ts"), named);

  assert.equal(
    appliedText(app, applyLedgerGuard(app, tool("literal"), ["orderId"]), "agent/tools/literal.ts", literal),
    toolSource(
      `  async execute({ text, orderId }: { text: string; orderId: string }, ctx) {
    return once(opKey(ctx, { orderId }), defaultStore(), async () => {
      return { text };
    });
  },`,
      `import { defaultStore, once, opKey } from "../lib/crashtest-idempotency.generated";\n`,
    ),
  );
});

test("the helper import gets the extension the app resolves", (t) => {
  const nodeNext = (options: string): string =>
    `{"compilerOptions":{"strict":true,"noEmit":true,"module":"NodeNext"${options}},"include":["agent/**/*.ts"]}`;
  const withRelative = NOTIFY.replace(`import { z } from "zod";\n`, `import { z } from "zod";\nimport { x } from "./x.js";\n`);
  const cases: { name: string; files: Record<string, string>; source: string; specifier: string }[] = [
    { name: "nodenext", files: { "tsconfig.json": nodeNext("") }, source: NOTIFY, specifier: "../lib/crashtest-idempotency.generated.js" },
    {
      name: "nodenext with .ts imports",
      files: { "tsconfig.json": nodeNext(`,"allowImportingTsExtensions":true`) },
      source: NOTIFY,
      specifier: "../lib/crashtest-idempotency.generated.ts",
    },
    {
      name: "nodenext from an extended tsconfig with comments",
      files: {
        "tsconfig.json": `// The app's settings.\n{ "extends": "./tsconfig.base.json", "include": ["agent/**/*.ts"] }\n`,
        "tsconfig.base.json": `{ "compilerOptions": { "strict": true, "noEmit": true, "moduleResolution": "nodenext", "module": "nodenext" } }`,
      },
      source: NOTIFY,
      specifier: "../lib/crashtest-idempotency.generated.js",
    },
    { name: "no tsconfig", files: {}, source: NOTIFY, specifier: "../lib/crashtest-idempotency.generated" },
    {
      name: "a relative .js import",
      files: { "agent/tools/x.ts": "export const x = 1;\n" },
      source: withRelative,
      specifier: "../lib/crashtest-idempotency.generated.js",
    },
  ];

  for (const c of cases) {
    const app = tempApp(t, { ...c.files, "agent/tools/notify.ts": c.source });

    const after = appliedText(app, applyLedgerGuard(app, tool("notify"), IDENTITY), "agent/tools/notify.ts", c.source);

    assert.ok(after.includes(`import { defaultStore, once, opKey } from "${c.specifier}";\n`), `${c.name}: ${after}`);
  }
});

test("a guard that would not type-check is refused with the compiler's message", (t) => {
  const app = tempApp(t, { "tsconfig.json": TSCONFIG, "agent/tools/x.ts": TYPED_INPUT, "agent/tools/notify.ts": NOTIFY });

  const result = applyLedgerGuard(app, tool("x"), ["orderId"]);

  assert.equal(result.applied, false);
  assert.match(result.reason ?? "", /^the edited agent\/tools\/x\.ts would not type-check: agent\/tools\/x\.ts: .*orderId/);
  assert.deepEqual(result.files, []);
  assert.equal(read(app, "agent/tools/x.ts"), TYPED_INPUT);
  assert.equal(existsSync(join(app, ...HELPER.split("/"))), false);

  // A guard that type-checks, with the helper it brings, is applied in the same app.
  assert.equal(appliedText(app, applyLedgerGuard(app, tool("notify"), IDENTITY), "agent/tools/notify.ts", NOTIFY), NOTIFY_GUARDED);
});

test("a tsconfig.json the type check cannot read refuses the patch, and nothing is written", (t) => {
  // A lab copy sits two directories below the app, so a relative `extends` that works in the app can miss there.
  const tsconfigs = {
    malformed: `{"compilerOptions":{"strict":true,"noEmit":true},"include":["agent/**/*.ts"`,
    "a missing base": `{"extends":"../../tsconfig.base.json","include":["agent/**/*.ts"]}`,
  };
  // NOTIFY has no relative import, so its helper import reads the tsconfig; RESEND_REL has one, so only the gate does.
  const RESEND_REL = RESEND.replace(`import { z } from "zod";\n`, `import { z } from "zod";\nimport { x } from "./x.js";\n`);

  for (const [name, tsconfig] of Object.entries(tsconfigs)) {
    const app = tempApp(t, { "tsconfig.json": tsconfig, "agent/tools/notify.ts": NOTIFY, "agent/tools/email.ts": RESEND_REL, "agent/tools/x.ts": "export const x = 1;\n" });

    for (const [result, rel] of [
      [applyLedgerGuard(app, tool("notify"), IDENTITY), "agent/tools/notify.ts"],
      [applyUpstreamKey(app, tool("email"), IDENTITY), "agent/tools/email.ts"],
    ] as const) {
      assert.equal(result.applied, false, name);
      assert.ok(result.reason?.startsWith(`the type check of ${rel} could not run: tsconfig.json: `), `${name}: ${result.reason}`);
      assert.deepEqual(result.files, [], name);
    }
    assert.equal(read(app, "agent/tools/notify.ts"), NOTIFY, name);
    assert.equal(read(app, "agent/tools/email.ts"), RESEND_REL, name);
    assert.equal(existsSync(join(app, ...HELPER.split("/"))), false, name);
  }
});

test("an app without tsconfig.json is patched as before", (t) => {
  const app = tempApp(t, { "agent/tools/x.ts": TYPED_INPUT, "agent/tools/notify.ts": NOTIFY });

  const typed = appliedText(app, applyLedgerGuard(app, tool("x"), ["orderId"]), "agent/tools/x.ts", TYPED_INPUT);
  assert.ok(typed.includes("return once(opKey(ctx, { orderId: input.orderId }), defaultStore(), async () => {"));
  assert.equal(appliedText(app, applyLedgerGuard(app, tool("notify"), IDENTITY), "agent/tools/notify.ts", NOTIFY), NOTIFY_GUARDED);
});

// ---------------------------------------------------------------- the repo's formatter

test("ledger-guard formats the tool file and type-checks the formatted text", (t) => {
  const split = { from: "defaultStore(), async", to: "defaultStore(),\n  async" };
  const app = tempApp(t, { "oxfmt.config.ts": "export default {};\n", "agent/tools/notify.ts": NOTIFY });
  installFakeFormatter(app, "oxfmt", { oxfmt: "cli.js" }, [split]);

  const result = applyLedgerGuard(app, tool("notify"), IDENTITY);

  const after = appliedText(app, result, "agent/tools/notify.ts", NOTIFY);
  assert.equal(after, NOTIFY_GUARDED.replace(split.from, split.to));
  assert.deepEqual(result.format, { formatter: "oxfmt", applied: true });
  assert.equal(result.files.find((f) => f.path === HELPER)?.after, HELPER_TEXT, "the helper is not formatted");

  // The type check sees what the formatter wrote: here a call the helper's types refuse.
  const typed = tempApp(t, { "tsconfig.json": TSCONFIG, "oxfmt.config.ts": "export default {};\n", "agent/tools/notify.ts": NOTIFY });
  installFakeFormatter(typed, "oxfmt", { oxfmt: "cli.js" }, [{ from: "defaultStore()", to: "defaultStore(1)" }]);
  const refused = applyLedgerGuard(typed, tool("notify"), IDENTITY);
  assert.equal(refused.applied, false);
  assert.match(refused.reason ?? "", /^the edited agent\/tools\/notify\.ts would not type-check: /);
  assert.equal(read(typed, "agent/tools/notify.ts"), NOTIFY);
});

test("formatted text that does not parse is dropped for the unformatted edit, with a reason", (t) => {
  const app = tempApp(t, { "oxfmt.config.ts": "export default {};\n", "agent/tools/notify.ts": NOTIFY });
  installFakeFormatter(app, "oxfmt", { oxfmt: "cli.js" }, [{ from: "return once(", to: "return once((" }]);

  const result = applyLedgerGuard(app, tool("notify"), IDENTITY);

  assert.equal(appliedText(app, result, "agent/tools/notify.ts", NOTIFY), NOTIFY_GUARDED);
  assert.deepEqual(result.format, { formatter: "oxfmt", applied: false, reason: "oxfmt returned text that does not parse" });
});

test("an app without a formatter config gets no format outcome beyond the formatter's absence", (t) => {
  const app = tempApp(t, { "agent/tools/notify.ts": NOTIFY });

  const result = applyLedgerGuard(app, tool("notify"), IDENTITY);

  assert.equal(appliedText(app, result, "agent/tools/notify.ts", NOTIFY), NOTIFY_GUARDED);
  assert.deepEqual(result.format, { formatter: null, applied: false });
});

test("a tool file outside the app is never touched", (t) => {
  const root = tempApp(t, { "outside.ts": NOTIFY, "app/package.json": "{}" });
  const app = join(root, "app");

  const result = applyLedgerGuard(app, { name: "outside", file: "../outside.ts", inputSchema: null }, IDENTITY);

  assert.deepEqual(result, { applied: false, reason: "tool file ../outside.ts is outside the app", files: [] });
  assert.equal(read(root, "outside.ts"), NOTIFY);
  assert.equal(existsSync(join(app, "agent")), false);

  // A directory link that leads out of the app counts as outside too ("junction" needs no privileges on Windows).
  mkdirSync(join(app, "agent"));
  symlinkSync(join(root, "elsewhere"), join(app, "agent", "tools"), "junction");
  put(root, "elsewhere/linked.ts", NOTIFY);
  const linked = applyLedgerGuard(app, tool("linked"), IDENTITY);
  assert.deepEqual(linked, { applied: false, reason: "tool file agent/tools/linked.ts is outside the app", files: [] });
  assert.equal(read(root, "elsewhere/linked.ts"), NOTIFY);
  assert.equal(existsSync(join(app, ...HELPER.split("/"))), false);
});
