#!/usr/bin/env node
// SPIKE (S6): tiny eve HTTP client.
//   node scripts/eve.mjs send <port> "<message>" [waitS]      -> creates a session, waits for the turn, prints events
//   node scripts/eve.mjs follow <port> <sessionId> "<message>"
//   node scripts/eve.mjs answer <port> <sessionId> <interactionId> [approve|deny]
//   node scripts/eve.mjs events <port> <sessionId>            -> compact event list (no follow)
//   node scripts/eve.mjs raw <port> <sessionId> [maxChars]
//   node scripts/eve.mjs wake <port>
const [cmd, port, ...rest] = process.argv.slice(2);
const base = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lines(sessionId) {
  const res = await fetch(`${base}/eve/v1/session/${sessionId}/stream?follow=false`, { signal: AbortSignal.timeout(15_000) });
  const text = await res.text();
  const out = [];
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch {}
  }
  return out;
}

async function events(sessionId) {
  const out = [];
  for (const j of await lines(sessionId)) for (const f of j.facts ?? []) out.push({ ...f, at: j.at });
  return out;
}

function compact(e) {
  const d = e.data ?? {};
  const bits = [e.at?.slice(11, 23), e.type];
  if (d.capability?.name) bits.push(d.capability.name);
  if (d.name) bits.push(d.name);
  if (d.input !== undefined) bits.push(`in=${JSON.stringify(d.input).slice(0, 300)}`);
  if (d.outcome) bits.push(`outcome=${d.outcome}`);
  if (d.output !== undefined) bits.push(`out=${JSON.stringify(d.output).slice(0, 500)}`);
  if (d.error) bits.push(`err=${JSON.stringify(d.error).slice(0, 500)}`);
  if (d.value !== undefined && typeof d.value === "string") bits.push(`value=${d.value.slice(0, 400)}`);
  if (d.request) bits.push(`request=${JSON.stringify(d.request).slice(0, 600)}`);
  if (d.requestId) bits.push(`requestId=${d.requestId}`);
  if (d.interactionId) bits.push(`interaction=${d.interactionId}`);
  if (d.usage) bits.push(`usage=${JSON.stringify(d.usage)}`);
  if (d.principal) bits.push(`principal=${JSON.stringify(d.principal)}`);
  return bits.join(" ");
}

async function waitIdle(sessionId, ms = 60_000) {
  const end = Date.now() + ms;
  let evs = [];
  while (Date.now() < end) {
    evs = await events(sessionId);
    const types = evs.map((e) => e.type);
    if (types.at(-1) === "delivery.settled" || types.at(-1) === "turn.settled" || /input\.requested|interaction\.requested|request\.opened/.test(types.at(-1) ?? "")) break;
    await sleep(1000);
  }
  return evs;
}

if (cmd === "send") {
  const res = await fetch(`${base}/eve/v1/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: rest[0] }) });
  const body = await res.json();
  console.log(JSON.stringify(body));
  if (!body.sessionId) process.exit(1);
  const evs = await waitIdle(body.sessionId, Number(rest[1] ?? 60) * 1000);
  for (const e of evs) console.log(compact(e));
} else if (cmd === "follow") {
  const [sessionId, message, waitS] = rest;
  const res = await fetch(`${base}/eve/v1/session/${sessionId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message }) });
  console.log(res.status, await res.text());
  await sleep(1500);
  for (const e of await waitIdle(sessionId, Number(waitS ?? 60) * 1000)) console.log(compact(e));
} else if (cmd === "answer") {
  const [sessionId, interactionId, optionId = "approve"] = rest;
  const res = await fetch(`${base}/eve/v1/session/${sessionId}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: [{ interactionId, optionId }] }) });
  console.log(res.status, await res.text());
  await sleep(1500);
  for (const e of await waitIdle(sessionId, 60_000)) console.log(compact(e));
} else if (cmd === "events") {
  for (const e of await events(rest[0])) console.log(compact(e));
} else if (cmd === "raw") {
  for (const e of await events(rest[0])) console.log(JSON.stringify(e).slice(0, Number(rest[1] ?? 2000)));
} else if (cmd === "wake") {
  const t = Date.now();
  const res = await fetch(`${base}/eve/v1/board/wake`, { method: "POST" });
  console.log(new Date().toISOString(), res.status, await res.text(), `${Date.now() - t}ms`);
} else {
  console.error("usage: eve.mjs send|follow|answer|events|raw|wake <port> ...");
  process.exit(2);
}
