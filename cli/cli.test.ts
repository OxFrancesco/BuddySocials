import { afterAll, beforeAll, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { receipt } from "../shared/files";

/**
 * Runs the real command against the real MCP endpoint (convex/mcp.ts on a test database). Only the sign-in service
 * and the file store are stand-ins, and both speak over HTTP like the real ones.
 */

const names = ["accounts", "agent", "comments", "compliance", "connect", "connectStore", "dashboard", "drafts", "files", "goals", "http", "layouts", "mcp", "media", "profiles", "publish", "slides"];
const modules = Object.fromEntries(names.map((name) => [`../convex/${name}.ts`, () => import(`../convex/${name}`)]));
modules["../convex/_generated/api.js"] = () => import("../convex/_generated/api");
const RATE_LIMITER_TEST: string = "@convex-dev/rate-limiter/test";
const { register } = (await import(RATE_LIMITER_TEST)) as { register: (t: unknown) => void };

const SECRET = "test-secret";
const ISSUER = "https://auth.test";
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const home = mkdtempSync(join(tmpdir(), "buddysocials-cli-"));
const picture = join(home, "photo.png");
const t = convexTest(schema, modules);
const { publicKey, privateKey } = await generateKeyPair("RS256");
const realFetch = globalThis.fetch;

/** How long the next access token lasts, in seconds. */
let lifetime = 300;
let refreshes = 0;
let refreshToken = "";
let challenge = "";
let uploads = 0;
let site = "";

async function tokens() {
  refreshToken = `refresh-${crypto.randomUUID()}`;
  const access_token = await new SignJWT({ email: "me@test.dev" }).setProtectedHeader({ alg: "RS256", kid: "k" }).setIssuer(ISSUER).setAudience(`${site}/mcp`).setIssuedAt().setExpirationTime("10m").sign(privateKey);
  return Response.json({ access_token, refresh_token: refreshToken, expires_in: lifetime });
}

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/.well-known/oauth-authorization-server") return Response.json({ issuer: ISSUER, authorization_endpoint: `${site}/authorize`, token_endpoint: `${site}/token`, registration_endpoint: `${site}/register` });
    if (url.pathname === "/register") return Response.json({ client_id: "cli", ...((await request.json()) as object) }, { status: 201 });
    if (url.pathname === "/authorize") {
      challenge = url.searchParams.get("code_challenge")!;
      expect(url.searchParams.get("resource")).toBe(`${site}/mcp`);
      return Response.redirect(`${url.searchParams.get("redirect_uri")}?code=abc&state=${url.searchParams.get("state")}`);
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(await request.text());
      if (form.get("grant_type") === "authorization_code") {
        const given = new Bun.CryptoHasher("sha256").update(form.get("code_verifier")!).digest("base64url");
        return given === challenge ? await tokens() : Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      // Like the real service, a refresh token works once.
      if (form.get("refresh_token") !== refreshToken) return Response.json({ error: "invalid_grant" }, { status: 400 });
      refreshes++;
      lifetime = 300;
      return await tokens();
    }
    if (url.pathname.startsWith("/files/upload/")) {
      uploads++;
      const body = await request.arrayBuffer();
      return Response.json({ storageId: await receipt(SECRET, { key: url.pathname.split("/").pop()!, byteSize: body.byteLength, mimeType: request.headers.get("content-type")!, sha256: null }) });
    }
    if (url.pathname.startsWith("/files/")) return new Response(PIXEL);
    const answer = await t.fetch(url.pathname, { method: request.method, headers: Object.fromEntries(request.headers), ...(request.method === "POST" ? { body: await request.text() } : {}) });
    // The sign-in service's address has to be https on the real server, so here it is swapped for this one.
    return new Response((await answer.text()).replaceAll(`"${ISSUER}"`, `"${site}"`), { status: answer.status, headers: answer.headers });
  },
});

beforeAll(async () => {
  site = `http://127.0.0.1:${server.port}`;
  writeFileSync(picture, PIXEL);
  Object.assign(process.env, { WORKOS_AUTHKIT_DOMAIN: "auth.test", CONVEX_SITE_URL: site, MEDIA_URL: `${site}/files`, MEDIA_SECRET: SECRET });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${ISSUER}/.well-known/`)) return Response.json({ jwks_uri: `${ISSUER}/keys` });
    if (url === `${ISSUER}/keys`) return Response.json({ keys: [{ ...(await exportJWK(publicKey)), kid: "k", alg: "RS256" }] });
    return realFetch(input, init);
  }) as typeof fetch;
  register(t);
  const me = t.withIdentity({ tokenIdentifier: "me", subject: "me", issuer: "test", email: "me@test.dev", emailVerified: true });
  await me.mutation(api.profiles.ensure, {});
  await t.run((ctx) => ctx.db.insert("accounts", { owner: "me", source: "direct", handle: "me", displayName: "Me", status: "connected", platform: "linkedin", platformAccountId: "1" }));
});
afterAll(() => {
  globalThis.fetch = realFetch;
  void server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

const start = (args: string[], stdin = "") =>
  Bun.spawn(["bun", join(import.meta.dir, "index.ts"), ...args], { env: { ...process.env, BUDDYSOCIALS_HOME: home, BUDDYSOCIALS_SERVER: site }, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });

async function cli(args: string[], stdin = "") {
  const run = start(args, stdin);
  const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
  return { out, err, code, value: code === 0 && /^[[{]/.test(out) ? (JSON.parse(out) as any) : null };
}

async function signIn() {
  const run = start(["login", "--no-browser"]);
  let shown = "";
  const reader = run.stderr.getReader();
  let link: string | undefined;
  while (!link) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`login ended: ${shown}`);
    shown += new TextDecoder().decode(value);
    link = /http:\/\/\S+\/authorize\S+(?=\n)/.exec(shown)?.[0];
  }
  // The person's browser.
  expect(await (await realFetch(link)).text()).toContain("You can close this tab");
  expect(await run.exited).toBe(0);
}

test("signing in, and everything after it, from a terminal", async () => {
  expect((await cli(["list-accounts"])).err).toContain("You aren't signed in. Run buddysocials-cli login.");
  await signIn();
  expect(statSync(join(home, "cli.json")).mode & 0o777).toBe(0o600);

  const listed = await cli(["commands"]);
  expect(listed.out.split("\n").filter(Boolean).length).toBe(((await (await t.fetch("/mcp", { method: "POST", headers: { authorization: `Bearer ${JSON.parse(readFileSync(join(home, "cli.json"), "utf8")).sessions[site].accessToken}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).json()) as any).result.tools.length);
  expect((await cli(["publish-post", "--help"])).out).toContain("--account-ids <array>  (required)");

  const [account] = (await cli(["list-accounts"])).value;
  const saved = await cli(["save-draft", "--text", "-", "--account-ids", account.accountId, "--file", picture, "--platform-text", '{"linkedin":"For work"}'], "From standard input\n");
  expect(saved.err).toBe("");
  const draft = (await cli(["get-draft", "--draft-id", saved.value.draft_id])).value;
  expect(draft).toMatchObject({ text: "From standard input", platformText: { linkedin: "For work" }, media: [{ mimeType: "image/png" }], status: "draft" });

  const goal = (await cli(["save-goal", "--metric", "views", "--target", "500", "--repeat", "false"])).value;
  expect((await cli(["list-goals"])).value.goals).toMatchObject([{ _id: goal.goal_id, target: 500, repeat: false }]);

  const product = { url: "tidepool.app", name: "Tidepool", summary: "Shows your month.", audience: "Busy people", problem: "Streaks reset", facts: ["Shows the whole month"] };
  const { product_id } = (await cli(["save-product", "--json", "-"], JSON.stringify(product))).value;
  const slide = (await cli(["make-slide", "--file", picture, "--text", "Look at the month"])).value;
  const post = (await cli(["save-idea-post", "--product-id", product_id, "--kind", "images", "--text", "Words", "--media-ids", slide.media_id])).value;
  expect(post.targets).toEqual([{ platform: "linkedin", handle: "me", issues: [] }]);
}, 60_000);

test("nothing public or permanent happens without --yes", async () => {
  const before = uploads;
  const [account] = (await cli(["list-accounts"])).value;
  const refused = await cli(["publish-post", "--text", "Hello", "--account-ids", account.accountId, "--file", picture]);
  expect(refused.code).toBe(1);
  expect(refused.err).toContain("Nothing was done.");
  expect(refused.err).toContain('"text": "Hello"');
  expect(uploads).toBe(before);
  expect(await t.run((ctx) => ctx.db.query("draftDeliveries").take(1))).toEqual([]);
  const later = new Date(Date.now() + 86_400_000).toISOString();
  expect((await cli(["save-draft", "--text", "Later", "--account-ids", account.accountId, "--scheduled-for", later])).err).toContain("Nothing was done.");
  expect((await cli(["update-youtube-video", "--account-id", "a", "--video-id", "v", "--visibility", "public"])).err).toContain("Nothing was done.");
  const planned = (await cli(["save-draft", "--text", "Later", "--account-ids", account.accountId, "--scheduled-for", later, "--yes"])).value;
  expect((await cli(["schedule-draft", "--draft-id", planned.draft_id, "--scheduled-for", later])).err).toContain("Nothing was done.");
  // Taking it off the schedule keeps it private, so nobody is asked.
  expect((await cli(["schedule-draft", "--draft-id", planned.draft_id, "--scheduled-for", "null"])).value).toEqual({ draft_id: planned.draft_id, scheduled_for: null });
  const [goal] = (await cli(["list-goals"])).value.goals;
  expect((await cli(["delete-goal", "--goal-id", goal._id, "--yes"])).value).toEqual({ deleted: true });
}, 30_000);

test("mistakes are explained", async () => {
  expect((await cli(["upload", home])).err).toContain("isn't a file.");
  expect((await cli(["lsit-drafts"])).err).toContain('There is no "lsit-drafts" command.');
  expect((await cli(["save-draft", "--text", "Hi"])).err).toContain("Missing --account-ids.");
  expect((await cli(["save-goal", "--target", "many", "--metric", "views"])).err).toContain("--target has to be a number.");
  expect((await cli(["list-posts", "--colour", "red"])).err).toContain("list-posts has no --colour.");
  expect((await cli(["get-draft", "--draft-id", "nope"])).err).not.toContain("at ");
  expect((await cli(["login", "--server", "http://example.com"])).err).toContain("isn't a server");
}, 30_000);

test("an expired sign-in renews itself once, even for commands running together", async () => {
  lifetime = 1;
  await signIn();
  const before = refreshes;
  const runs = await Promise.all([cli(["list-goals"]), cli(["list-accounts"]), cli(["list-drafts"]), cli(["get-ideas"])]);
  expect(runs.map((run) => run.err)).toEqual(["", "", "", ""]);
  expect(refreshes - before).toBe(1);
  await cli(["logout"]);
  expect((await cli(["status"])).value).toEqual({ server: site, signed_in: false });
}, 30_000);
