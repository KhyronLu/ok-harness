import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  chmodSync,
  readFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ACP_TIMEOUT_MS } from "../server/local.mjs";

test("ACP member turns allow ten minutes while the caller can still abort", () => {
  assert.equal(ACP_TIMEOUT_MS, 10 * 60 * 1000);
});

// A stand-in Antigravity CLI: it asks to run a command, which OK Harness
// refuses, then stops without a word. The second prompt gets an answer.
const fakeAgent = (sdk, log) => `#!${process.execPath}
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION } from ${JSON.stringify(sdk)}
import { Readable, Writable } from 'node:stream'
import { appendFileSync } from 'node:fs'
const log = (x) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(x) + '\\n')
let turns = 0
new AgentSideConnection(
  (conn) => ({
    initialize: async () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }),
    newSession: async () => ({ sessionId: 's1' }),
    authenticate: async () => ({}),
    cancel: async () => {},
    prompt: async ({ sessionId, prompt }) => {
      turns++
      log({ turn: turns, text: prompt[0].text })
      if (turns === 1) {
        const r = await conn.requestPermission({
          sessionId,
          toolCall: { toolCallId: 't1', title: 'ls -la test', kind: 'execute', status: 'pending' },
          options: [
            { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
            { optionId: 'no', name: 'Reject', kind: 'reject_once' },
          ],
        })
        log({ outcome: r.outcome })
        return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 0, totalTokens: 10 } }
      }
      await conn.sessionUpdate({
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Read todo.mjs instead.' } },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 } }
    },
  }),
  ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
)
`;

test("an ACP member that stops after a refused command gets one more turn in the same session", (t) => {
  const home = mkdtempSync(join(tmpdir(), "okh-acp-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = join(home, "log.jsonl");
  const sdk = pathToFileURL(
    resolve("node_modules/@agentclientprotocol/sdk/dist/acp.js"),
  ).href;
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  const agy = join(home, ".local", "bin", "agy");
  writeFileSync(agy, fakeAgent(sdk, log));
  chmodSync(agy, 0o755);
  const local = pathToFileURL(resolve("server/local.mjs")).href;
  const script = `
    import { answer } from ${JSON.stringify(local)}
    const reported = []
    const meter = { start() {}, report: (u) => reported.push(u), tools: { denied() {}, acp() {}, note() {}, read: () => ({ tools: [] }) } }
    const text = await answer('antigravity', 'Look at the project', '', AbortSignal.timeout(20000), () => {}, false, '', { cwd: ${JSON.stringify(home)}, meter })
    console.log(JSON.stringify({ text, usage: reported.at(-1) }))
  `;
  const out = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      env: { ...process.env, HOME: home },
      encoding: "utf8",
      timeout: 30000,
    },
  );
  const { text, usage } = JSON.parse(out.trim().split("\n").at(-1));
  assert.equal(text, "Read todo.mjs instead.");
  // Usage covers both turns.
  assert.equal(usage.input, 15);
  assert.equal(usage.output, 7);
  const rows = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(rows[1].outcome, { outcome: "selected", optionId: "no" });
  assert.equal(rows[0].text, "Look at the project");
  assert.match(rows[2].text, /已被拒绝[\s\S]*读取文件的工具/);
  assert.equal(rows.filter((r) => r.turn).length, 2);
});
