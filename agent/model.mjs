// The model behind the loop: a chat call through the Vercel AI Gateway, or replies recorded from
// one. Each recorded reply carries the sha256 of its prompt, so a replay fails loudly once the
// prompt changes instead of answering a question nobody asked.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const GATEWAY = "https://ai-gateway.vercel.sh/v1/chat/completions";
const sha = (messages) => createHash("sha256").update(JSON.stringify(messages)).digest("hex");

// spec is "replay" or a gateway model ID such as "anthropic/claude-sonnet-5.5". With record, each
// reply is written to replayFile as it arrives. Returns async (messages) => reply text.
export function createModel(spec, { replayFile, record = false }) {
  if (spec === "replay") {
    const { replies } = JSON.parse(readFileSync(replayFile, "utf8"));
    let i = 0;
    return async (messages) => {
      const r = replies[i++];
      if (!r) throw new Error(`${replayFile} holds ${replies.length} replies; the loop asked for more`);
      const asked = sha(messages);
      if (r.promptSha256 !== asked) throw new Error(`reply ${i} in ${replayFile} answers prompt ${r.promptSha256}, not ${asked}; record again`);
      return r.reply;
    };
  }
  const key = process.env.AI_GATEWAY_API_KEY;
  if (!key) throw new Error("set AI_GATEWAY_API_KEY to call a model, or use --model replay");
  const recording = { model: spec, replies: [] };
  // Rate limits, gateway errors, and dropped connections are retried; anything else fails at once.
  async function call(messages) {
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetch(GATEWAY, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({ model: spec, messages, max_tokens: 16000 }),
          signal: AbortSignal.timeout(300_000),
        });
      } catch (e) {
        if (attempt === 4) throw new Error(`${spec}: ${e.message}`);
      }
      if (res?.ok) return (await res.json()).choices[0].message.content ?? "";
      if (res && !(res.status === 429 || res.status >= 500)) throw new Error(`${spec}: HTTP ${res.status} ${await res.text()}`);
      if (attempt === 4) throw new Error(`${spec}: HTTP ${res.status} ${await res.text()}`);
      await new Promise((ok) => setTimeout(ok, 5000 * 3 ** (attempt - 1)));
    }
  }
  return async (messages) => {
    const reply = await call(messages);
    if (record) {
      recording.replies.push({ promptSha256: sha(messages), reply });
      writeFileSync(replayFile, `${JSON.stringify(recording, null, 2)}\n`);
    }
    return reply;
  };
}
