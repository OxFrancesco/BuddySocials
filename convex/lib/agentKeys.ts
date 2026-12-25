/** Kept apart from the code that uses the keys, so queries can ask what is set up without loading it. */
export function agentKey(name: "CONTEXT_DEV_API_KEY" | "EXA_API_KEY" | "OPENROUTER_API_KEY"): string | null {
  return process.env[name]?.trim() || null;
}

/** Reading pages and writing are both needed. Without the LinkedIn search, trends come from the other three networks. */
export function agentIsSetUp(): boolean {
  return agentKey("OPENROUTER_API_KEY") !== null && agentKey("CONTEXT_DEV_API_KEY") !== null;
}
