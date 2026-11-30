import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTemplate, templateProblems, type TemplateRequest } from "../../src/preload/fixture-template.ts";

const REQ: TemplateRequest = {
  path: "/spaces/demo/entries/contentful-abc-entry/",
  body: { fields: { title: { "en-US": "Hi" } }, n: 3, list: ["a", "b"] },
};

test("a whole-string token becomes the request value with its JSON type", () => {
  const fixture = { sys: { id: "{{path.-1}}" }, fields: "{{body.fields}}", n: "{{body.n}}", all: "{{body}}", second: "{{body.list.1}}" };
  const before = structuredClone(fixture);
  assert.deepEqual(resolveTemplate(fixture, REQ), {
    sys: { id: "contentful-abc-entry" },
    fields: { title: { "en-US": "Hi" } },
    n: 3,
    all: REQ.body,
    second: "b",
  });
  assert.deepEqual(fixture, before);
});

test("path tokens count non-empty segments from 0, and negative ones from the end", () => {
  assert.equal(resolveTemplate("{{path.0}}", REQ), "spaces");
  assert.equal(resolveTemplate("{{path.-2}}", REQ), "entries");
});

test("a token inside longer text is interpolated as text", () => {
  assert.equal(resolveTemplate("id={{path.1}} n={{body.n}} f={{body.fields}}", REQ), 'id=demo n=3 f={"title":{"en-US":"Hi"}}');
});

test("a missing value is null as a whole token and empty inside text", () => {
  assert.deepEqual(resolveTemplate({ a: "{{path.9}}", b: "x{{body.nope.deeper}}y", c: "{{body.list.7}}", d: "{{body.constructor}}" }, REQ), {
    a: null,
    b: "xy",
    c: null,
    d: null,
  });
  assert.equal(resolveTemplate("{{body.a}}", { path: "/", body: "plain text" }), null);
});

test("text that is not a path or body token stays literal", () => {
  const literal = { greeting: "Hello {{firstName}}", raw: "{{path}}", other: "{{bodyText}}", spaced: "{{ body.n }}" };
  assert.deepEqual(resolveTemplate(literal, REQ), literal);
  assert.deepEqual(templateProblems(literal), []);
});

test("templateProblems lists malformed path and body tokens at any depth", () => {
  const value = { a: ["{{path.x}}"], b: { c: "{{body.}}" }, d: "{{body..a}}", e: "{{path.1.2}}", ok: "{{path.-1}} {{body.a.0}}" };
  assert.deepEqual(templateProblems(value), ["{{path.x}}", "{{body.}}", "{{body..a}}", "{{path.1.2}}"]);
});
