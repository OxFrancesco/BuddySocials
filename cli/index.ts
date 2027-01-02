#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { callTool, listTools, login, logout, Problem, serverUrl, signedInTo, type Property, type Tool } from "./server";

/**
 * BuddySocials in the terminal. Every command is a tool of the MCP server, read from the server itself,
 * so whatever an agent can do through MCP works here too.
 */

const USAGE = `buddysocials-cli <command> [options]

  login [--server dev] [--no-browser]   Sign in
  logout                                Sign out
  status                                Show the server and whether you're signed in
  commands                              List every command
  <command> --help                      Show a command's options
  upload <file>...                      Upload files and get their media IDs

Every command prints JSON.

  --file <path>     Upload a file and attach it, on commands that take media
  --cover-file <path>
  --json <file|->   Read the options from a JSON file, or from standard input with -
  --yes             Needed for commands that post, schedule, change something in public or delete
  --server <name>   production, dev or an address. The last one you signed in to is used otherwise`;

const TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};
/** What the upload link takes. */
const MAX_UPLOAD = 100 * 1024 * 1024;

type Options = { values: Map<string, string[]>; flags: Set<string>; words: string[] };

const plain = (name: string) => name.replaceAll("-", "_");
const dashed = (name: string) => name.replaceAll("_", "-");
const typesOf = (property: Property): string[] => (Array.isArray(property.type) ? property.type : [property.type ?? "string"]);

/** Splits the command line. `switches` are options that stand alone, without a value. */
function parse(args: string[], switches: ReadonlySet<string>): Options {
  const options: Options = { values: new Map(), flags: new Set(), words: [] };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) {
      options.words.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const name = plain(arg.slice(2, equals < 0 ? undefined : equals));
    if (equals < 0 && switches.has(name)) {
      options.flags.add(name);
      continue;
    }
    const value = equals < 0 ? args[++index] : arg.slice(equals + 1);
    if (value === undefined) throw new Problem(`--${dashed(name)} needs a value.`);
    options.values.set(name, [...(options.values.get(name) ?? []), value]);
  }
  return options;
}

function json(text: string, name: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Problem(`--${dashed(name)} has to be JSON.`);
  }
}

/** Turns what was typed into what the tool takes. */
function convert(name: string, property: Property, given: string[]): unknown {
  const types = typesOf(property);
  if (types.includes("array")) {
    // A whole list as JSON, or the option once for each entry.
    if (given.length === 1 && given[0]!.trim().startsWith("[")) return json(given[0]!, name);
    return property.items?.type === "string" ? given : given.map((entry) => json(entry, name));
  }
  if (given.length > 1) throw new Problem(`--${dashed(name)} was given more than once.`);
  const value = given[0]!;
  if (value === "null" && types.includes("null")) return null;
  if (types.includes("object")) return json(value, name);
  if (types.includes("number") && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (types.includes("string")) return value === "-" ? readFileSync(0, "utf8").replace(/\n$/, "") : value;
  if (types.includes("boolean")) {
    if (value === "true" || value === "false") return value === "true";
    throw new Problem(`--${dashed(name)} has to be true or false.`);
  }
  throw new Problem(`--${dashed(name)} has to be a number.`);
}

/** `any` also takes files that go with a library piece, such as captions, which the store keeps without a type of their own. */
async function upload(server: string, path: string, any = false): Promise<{ media_id: string; file: string }> {
  const type = TYPES[extname(path).toLowerCase()] ?? (any ? "application/octet-stream" : undefined);
  if (!type) throw new Problem(`${path}: use a JPEG, PNG, WebP, GIF, MP4 or MOV file.`);
  const found = statSync(path, { throwIfNoEntry: false });
  if (found === undefined) throw new Problem(`${path} doesn't exist.`);
  if (!found.isFile()) throw new Problem(`${path} isn't a file.`);
  const { size } = found;
  if (size > MAX_UPLOAD) throw new Problem(`${basename(path)} is over 100 MB. Put it at a public link and use add-media-from-url.`);
  const { upload_url: url } = (await callTool(server, "create_media_upload", {})) as { upload_url: string };
  const response = await fetch(url, { method: "POST", headers: { "content-type": type }, body: readFileSync(path) });
  const answer = (await response.json().catch(() => null)) as { storageId?: string } | null;
  if (!response.ok || !answer?.storageId) throw new Problem(`${basename(path)} couldn't be uploaded (${response.status}).`);
  return { media_id: answer.storageId, file: path };
}

function describe(tool: Tool): string {
  const required = new Set(tool.inputSchema.required ?? []);
  const rows = Object.entries(tool.inputSchema.properties).map(([name, property]) => {
    const kind = property.enum ? property.enum.join("|") : typesOf(property).filter((type) => type !== "null").join("|");
    return `  --${dashed(name)} <${kind}>${required.has(name) ? "  (required)" : ""}${property.description ? `\n      ${property.description}` : ""}`;
  });
  const files = takesFiles(tool) ? ["  --file <path>\n      Uploads a file and uses it here."] : [];
  const yes =
    "scheduled_for" in tool.inputSchema.properties ? ["  --yes  (required when it schedules)\n      The post goes out in public at that time."]
    : tool.annotations?.destructiveHint ? ["  --yes  (required)\n      This changes something in public or deletes it."]
    : [];
  return [`buddysocials-cli ${dashed(tool.name)}`, "", tool.description, "", ...rows, ...files, ...yes].join("\n");
}

/** Scheduling is public too, only later. Taking a schedule off never is. */
const needsYes = (tool: Tool, args: Record<string, unknown>) =>
  "scheduled_for" in tool.inputSchema.properties ? (args["scheduled_for"] ?? null) !== null : tool.annotations?.destructiveHint === true;

const takesFiles = (tool: Tool) => "media_ids" in tool.inputSchema.properties || "media_id" in tool.inputSchema.properties;

const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

async function run(server: string, tool: Tool, options: Options) {
  const { properties, required = [] } = tool.inputSchema;
  if (options.words.length > 0) throw new Problem(`"${options.words[0]}" isn't an option. Put text in quotes after its option, like --text "Hello".`);
  let args: Record<string, unknown> = {};
  const source = options.values.get("json")?.[0];
  if (source !== undefined) {
    const read = json(readFileSync(source === "-" ? 0 : source, "utf8"), "json");
    if (typeof read !== "object" || read === null || Array.isArray(read)) throw new Problem("--json has to hold one JSON object.");
    args = read as Record<string, unknown>;
  }
  const files = options.values.get("file") ?? [];
  const cover = options.values.get("cover_file")?.[0];
  for (const [name, given] of options.values) {
    if (["json", "file", "cover_file", "server"].includes(name)) continue;
    const property = properties[name];
    if (!property) throw new Problem(`${dashed(tool.name)} has no --${dashed(name)}. See buddysocials-cli ${dashed(tool.name)} --help.`);
    args[name] = convert(name, property, given);
  }
  for (const name of Object.keys(args)) if (!properties[name]) throw new Problem(`${dashed(tool.name)} has no "${name}".`);
  for (const name of options.flags) if (properties[name]) args[name] = true;
  if (files.length > 0 && !takesFiles(tool)) throw new Problem(`${dashed(tool.name)} doesn't take files.`);
  if (files.length > 1 && !("media_ids" in properties)) throw new Problem(`${dashed(tool.name)} takes one file.`);
  if (cover !== undefined && !("cover_id" in properties)) throw new Problem(`${dashed(tool.name)} doesn't take a cover.`);
  const missing = required.filter((name) => !(name in args) && !(name === "media_id" && files.length > 0));
  if (missing.length > 0) throw new Problem(`Missing ${missing.map((name) => `--${dashed(name)}`).join(", ")}. See buddysocials-cli ${dashed(tool.name)} --help.`);
  // Asked before anything is uploaded or sent.
  if (needsYes(tool, args) && !options.flags.has("yes")) {
    throw new Problem(`Nothing was done. ${dashed(tool.name)} changes something in public or deletes it. Run it again with --yes to go ahead:\n${JSON.stringify({ ...args, ...(files.length > 0 ? { files } : {}) }, null, 2)}`);
  }
  const uploaded: string[] = [];
  for (const file of files) uploaded.push((await upload(server, file)).media_id);
  if (uploaded.length > 0) {
    if ("media_ids" in properties) args["media_ids"] = [...((args["media_ids"] as string[] | undefined) ?? []), ...uploaded];
    else args["media_id"] = uploaded[0];
  }
  if (cover !== undefined) args["cover_id"] = (await upload(server, cover)).media_id;
  print(await callTool(server, tool.name, args));
}

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const own = new Set(["help", "yes", "no_browser"]);
  if (command === "login") {
    const early = parse(rest, own);
    const server = serverUrl(early.values.get("server")?.[0]);
    await login(server, { browser: !early.flags.has("no_browser") });
    process.stderr.write(`Signed in to ${server}.\n`);
    return;
  }
  // Only this option is needed before the tools are known, and a tool's own switches may not be parsed right yet.
  const at = rest.findIndex((arg) => arg === "--server" || arg.startsWith("--server="));
  const server = serverUrl(at < 0 ? undefined : rest[at]!.includes("=") ? rest[at]!.slice(9) : rest[at + 1]);
  if (command === "logout") {
    process.stderr.write((await logout(server)) ? `Signed out of ${server}.\n` : `You weren't signed in to ${server}.\n`);
    return;
  }
  if (command === "status") {
    print({ server, signed_in: signedInTo().includes(server) });
    return;
  }
  if (command === "upload") {
    const { words } = parse(rest, own);
    if (words.length === 0) throw new Problem("Name a file to upload.");
    const done = [];
    for (const path of words) done.push(await upload(server, path, true));
    print(done);
    return;
  }
  const tools = await listTools(server);
  if (command === "commands") {
    const width = Math.max(...tools.map((tool) => tool.name.length)) + 2;
    for (const tool of tools) process.stdout.write(`${dashed(tool.name).padEnd(width)}${tool.description.split(/(?<=\.)\s/)[0]}\n`);
    return;
  }
  const tool = tools.find((entry) => entry.name === plain(command));
  if (!tool) throw new Problem(`There is no "${command}" command. Run buddysocials-cli commands to see them all.`);
  const switches = Object.entries(tool.inputSchema.properties).flatMap(([name, property]) => (typesOf(property).includes("boolean") ? [name] : []));
  // "--done false" has a value and "--done" alone doesn't, so a switch followed by true or false keeps it.
  const options = parse(rest.flatMap((arg, index) => (/^(true|false)$/.test(arg) && switches.includes(plain((rest[index - 1] ?? "").slice(2))) ? [] : /^--/.test(arg) && switches.includes(plain(arg.slice(2))) && /^(true|false)$/.test(rest[index + 1] ?? "") ? [`${arg}=${rest[index + 1]}`] : [arg])), new Set([...own, ...switches]));
  if (options.flags.has("help")) {
    process.stdout.write(`${describe(tool)}\n`);
    return;
  }
  await run(server, tool, options);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Problem ? error.message : String(error instanceof Error ? (error.stack ?? error.message) : error)}\n`);
  process.exitCode = 1;
});
