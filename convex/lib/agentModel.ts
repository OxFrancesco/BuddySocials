import { Effect, Schema } from "effect";
import { agentKey } from "./agentKeys";
import { AgentError, postJson } from "./agentWeb";

/** Writing and pictures, through OpenRouter. Each answer comes with what it cost in US dollars. */

const WRITER = () => process.env.AGENT_MODEL?.trim() || "google/gemini-4-neon";
const PAINTER = () => process.env.AGENT_IMAGE_MODEL?.trim() || "google/gemini-nano-banana-3";

/** Only providers that don't train on requests, as the privacy policy promises. They may still keep them for a while against abuse. */
const PRIVATE = { data_collection: "deny" } as const;

const Usage = Schema.optionalKey(Schema.Struct({ cost: Schema.optionalKey(Schema.NullOr(Schema.Number)) }));

const Completion = Schema.Struct({
  choices: Schema.Array(Schema.Struct({ message: Schema.Struct({ content: Schema.NullOr(Schema.String) }) })),
  usage: Usage,
});

const Pictures = Schema.Struct({
  data: Schema.Array(Schema.Struct({ b64_json: Schema.optionalKey(Schema.String), media_type: Schema.optionalKey(Schema.String) })),
  usage: Usage,
});

const headers = Effect.suspend(() => {
  const key = agentKey("OPENROUTER_API_KEY");
  return key === null
    ? Effect.fail(new AgentError({ message: "Ideas aren't available yet.", retryable: false }))
    : Effect.succeed({ authorization: `Bearer ${key}`, "x-title": "BuddySocials" });
});

/** Asks the writer for an answer shaped like `schema`. `system` holds our rules; `material` holds text from the web. */
export const write = <S extends Schema.Constraint>(schema: S, name: string, system: string, material: string) =>
  Effect.gen(function* () {
    const { schema: shape, definitions } = Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" });
    const answer = yield* postJson(Completion, {
      url: "https://openrouter.ai/api/v1/chat/completions",
      service: "The writer",
      headers: yield* headers,
      body: {
        model: WRITER(),
        messages: [
          { role: "system", content: system },
          { role: "user", content: material },
        ],
        max_tokens: 8000,
        provider: { require_parameters: true, ...PRIVATE },
        response_format: {
          type: "json_schema",
          json_schema: { name, strict: true, schema: Object.keys(definitions).length > 0 ? { ...shape, $defs: definitions } : shape },
        },
      },
      timeoutMs: 120_000,
      retry: true,
    });
    const unreadable = new AgentError({ message: "Couldn't generate the post. Try again.", retryable: true });
    const content = answer.choices[0]?.message.content;
    if (!content) return yield* unreadable;
    const value = yield* Effect.try({ try: () => JSON.parse(content) as unknown, catch: () => unreadable }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(() => unreadable),
    );
    return { value, usd: answer.usage?.cost ?? null };
  });

/** Draws one picture. `references` are links to pictures it should follow, such as the product's own screenshots. */
export const paint = Effect.fn("Agent.paint")(function* (prompt: string, shape: "4:5" | "9:16", references: readonly string[]) {
  const answer = yield* postJson(Pictures, {
    url: "https://openrouter.ai/api/v1/images",
    service: "Picture making",
    headers: yield* headers,
    body: {
      model: PAINTER(),
      prompt,
      aspect_ratio: shape,
      resolution: "1K",
      provider: PRIVATE,
      ...(references.length > 0 ? { input_references: references.map((url) => ({ type: "image_url", image_url: { url } })) } : {}),
    },
    timeoutMs: 180_000,
    // A picture that timed out may still be charged for, so it isn't asked for twice.
    retry: false,
  });
  const picture = answer.data[0];
  const mimeType = picture?.media_type ?? "image/png";
  // The slide maker reads these two formats only.
  if (!picture?.b64_json || !/^image\/(png|jpeg)$/.test(mimeType)) return yield* new AgentError({ message: "Couldn't generate an image. Try again.", retryable: false });
  return { base64: picture.b64_json, mimeType, usd: answer.usage?.cost ?? null };
});
