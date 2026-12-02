// Zoo helper: a generic higher-order wrapper around a tool's execute, the shape of a wrapper that sets up some
// scope (a tenant, a locale, a trace) and then calls the function with the input and the context it was given.
export function withScope<I, C, R>(fn: (input: I, ctx: C) => Promise<R>): (input: I, ctx: C) => Promise<R> {
  return (input, ctx) => fn(input, ctx);
}
