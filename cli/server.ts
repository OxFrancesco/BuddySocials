import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";

/** Signing in to BuddySocials and calling its MCP server (convex/mcp.ts). */

export const SERVERS: Record<string, string> = {
  production: "https://grand-dog-690.convex.site",
  dev: "https://perfect-vole-798.convex.site",
};

/** A mistake the person can fix; shown without a stack trace. */
export class Problem extends Error {}
/** The network failed, which says nothing about whether the sign-in is still good. */
class Unreachable extends Problem {}

type Session = { server: string; clientId: string; tokenEndpoint: string; accessToken: string; refreshToken: string | null; expiresAt: number };
type Saved = { current: string; sessions: Record<string, Session> };

const folder = () => process.env.BUDDYSOCIALS_HOME ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "buddysocials");
const sessionFile = () => join(folder(), "cli.json");

function load(): Saved {
  try {
    return JSON.parse(readFileSync(sessionFile(), "utf8")) as Saved;
  } catch {
    return { current: "", sessions: {} };
  }
}

function store(saved: Saved) {
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  // Written whole and then swapped in, so a stopped command can't leave half a file, and only this user can read it.
  const next = `${sessionFile()}.${process.pid}`;
  writeFileSync(next, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, sessionFile());
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Runs one command at a time: a refresh token works once, so two refreshes together would sign the person out. */
async function alone<T>(work: () => Promise<T>): Promise<T> {
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  const lock = join(folder(), "refreshing");
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      // Left behind by a command that was killed.
      const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (since !== undefined && Date.now() - since > 60_000) rmSync(lock, { recursive: true, force: true });
      else if (tries > 300) throw new Problem("Another buddysocials-cli command is stuck signing in. Try again in a minute.");
      await sleep(100);
    }
  }
  try {
    return await work();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** The server to use: the option, then the environment, then the last sign-in, then production. */
export function serverUrl(option?: string): string {
  const asked = option ?? process.env.BUDDYSOCIALS_SERVER ?? (load().current || "production");
  const url = SERVERS[asked] ?? asked;
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url);
  if (!local && !/^https:\/\/[^/\s]+$/.test(url)) throw new Problem(`"${asked}" isn't a server. Use production, dev or an https:// address without a path.`);
  return url;
}

async function getJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url).catch(() => null);
  if (!response?.ok) throw new Problem(`Couldn't reach ${new URL(url).host}. Check your connection and try again.`);
  return (await response.json()) as Record<string, unknown>;
}

const wanted = (source: Record<string, unknown>, name: string): string => {
  if (typeof source[name] !== "string") throw new Problem("The sign-in service gave an answer this version doesn't understand. Update the CLI.");
  return source[name];
};

async function askForTokens(endpoint: string, form: Record<string, string>) {
  const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form), signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (response === null) throw new Unreachable(`Couldn't reach ${new URL(endpoint).host}. Check your connection and try again.`);
  const answer = (await response.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!response.ok || !answer.access_token) throw new Problem(`Sign-in failed: ${answer.error_description ?? answer.error ?? response.status}`);
  return { accessToken: answer.access_token, refreshToken: answer.refresh_token ?? null, expiresAt: Date.now() + (answer.expires_in ?? 300) * 1000 };
}

function openBrowser(url: string) {
  const [command, ...args] = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  const child = spawn(command!, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

/** Signs in through the browser (OAuth with PKCE), the way AI apps sign in to this server. */
export async function login(server: string, options: { browser: boolean }): Promise<void> {
  const resource = await getJson(`${server}/.well-known/oauth-protected-resource/mcp`);
  const issuer = Array.isArray(resource["authorization_servers"]) ? String(resource["authorization_servers"][0]) : "";
  const service = await getJson(`${issuer}/.well-known/oauth-authorization-server`);
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");

  let arrived: (address: URL) => void = () => {};
  const answer = new Promise<URL>((resolve) => (arrived = resolve));
  const listener = createServer((request, response) => {
    const address = new URL(request.url ?? "/", "http://127.0.0.1");
    const ours = address.pathname === "/callback" && address.searchParams.get("state") === state;
    response.writeHead(ours ? 200 : 404, { "content-type": "text/plain; charset=utf-8" });
    response.end(ours ? "You can close this tab and go back to the terminal." : "Not found");
    if (ours) arrived(address);
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const redirect = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`;
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const registered = await fetch(wanted(service, "registration_endpoint"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "BuddySocials CLI", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
    });
    if (!registered.ok) throw new Problem(`The sign-in service refused this app (${registered.status}). Try again later.`);
    const clientId = wanted((await registered.json()) as Record<string, unknown>, "client_id");
    const page = new URL(wanted(service, "authorization_endpoint"));
    page.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirect,
      scope: "openid profile email offline_access",
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource: `${server}/mcp`,
    }).toString();
    process.stderr.write(`${options.browser ? "Opening your browser. If it doesn't open, use this link" : "Open this link to sign in"}:\n${page}\n`);
    if (options.browser) openBrowser(page.toString());
    if (process.stdin.isTTY) {
      // On another machine the last page can't load, but its address has everything needed.
      process.stderr.write("\nSigning in on another computer? Paste the address of the last page here, even if it didn't load:\n");
      prompt.on("line", (line) => {
        try {
          const address = new URL(line.trim());
          if (address.searchParams.get("state") === state) arrived(address);
          else process.stderr.write("That address is from another sign-in. Try again:\n");
        } catch {
          if (line.trim()) process.stderr.write("That isn't an address. Try again:\n");
        }
      });
    }
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Problem("Nobody signed in within 5 minutes. Run buddysocials-cli login again.")), 300_000)));
    const back = await Promise.race([answer, late]);
    const code = back.searchParams.get("code");
    if (!code) throw new Problem(`Sign-in failed: ${back.searchParams.get("error_description") ?? back.searchParams.get("error") ?? "no code came back"}`);
    const tokenEndpoint = wanted(service, "token_endpoint");
    const tokens = await askForTokens(tokenEndpoint, { grant_type: "authorization_code", code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: `${server}/mcp` });
    const session: Session = { server, clientId, tokenEndpoint, ...tokens };
    // Checked before it is saved: the sign-in may belong to an email BuddySocials doesn't know.
    await request(session, "tools/list", {});
    await alone(async () => store({ current: server, sessions: { ...load().sessions, [server]: session } }));
  } finally {
    clearTimeout(timer);
    prompt.close();
    listener.close();
    listener.closeAllConnections();
  }
}

/** Waits for a refresh that is under way, which would otherwise save the sign-in again. */
export const logout = (server: string): Promise<boolean> =>
  alone(async () => {
    const saved = load();
    const had = server in saved.sessions;
    delete saved.sessions[server];
    store({ current: saved.current === server ? "" : saved.current, sessions: saved.sessions });
    return had;
  });

export const signedInTo = (): string[] => Object.keys(load().sessions);

async function session(server: string): Promise<Session> {
  const found = () => {
    const saved = load().sessions[server];
    if (!saved) throw new Problem("You aren't signed in. Run buddysocials-cli login.");
    return saved;
  };
  const fresh = (entry: Session) => entry.expiresAt - Date.now() > 60_000;
  const saved = found();
  if (fresh(saved)) return saved;
  return await alone(async () => {
    // Another command may have refreshed it while this one waited.
    const latest = found();
    if (fresh(latest)) return latest;
    if (!latest.refreshToken) throw new Problem("Your sign-in has expired. Run buddysocials-cli login.");
    const tokens = await askForTokens(latest.tokenEndpoint, { grant_type: "refresh_token", refresh_token: latest.refreshToken, client_id: latest.clientId, resource: `${server}/mcp` }).catch((error: unknown) => {
      throw error instanceof Problem && !(error instanceof Unreachable) ? new Problem("Your sign-in has expired. Run buddysocials-cli login.") : error;
    });
    const next: Session = { ...latest, ...tokens, refreshToken: tokens.refreshToken ?? latest.refreshToken };
    const all = load();
    store({ ...all, sessions: { ...all.sessions, [server]: next } });
    return next;
  });
}

async function request(from: Session, method: string, params: unknown): Promise<any> {
  const response = await fetch(`${from.server}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${from.accessToken}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }).catch(() => null);
  if (response === null) throw new Problem(`Couldn't reach ${new URL(from.server).host}. Check your connection and try again.`);
  const answer = (await response.json().catch(() => null)) as any;
  if (response.status === 401) throw new Problem(`${answer?.error_description ?? "The sign-in was refused."} Run buddysocials-cli login.`);
  if (!response.ok) throw new Problem(answer?.error?.message ?? answer?.error ?? `The server answered ${response.status}.`);
  if (answer?.error) throw new Problem(answer.error.message);
  return answer.result;
}

export type Tool = {
  name: string;
  description: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  inputSchema: { properties: Record<string, Property>; required?: string[] };
};
export type Property = { type?: string | string[]; enum?: unknown[]; description?: string; items?: Property };

export async function listTools(server: string): Promise<Tool[]> {
  return (await request(await session(server), "tools/list", {})).tools as Tool[];
}

/** Runs one tool and returns its answer. */
export async function callTool(server: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const result = (await request(await session(server), "tools/call", { name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const text = result.content[0]?.text ?? "";
  if (result.isError) throw new Problem(text);
  return JSON.parse(text) as unknown;
}
