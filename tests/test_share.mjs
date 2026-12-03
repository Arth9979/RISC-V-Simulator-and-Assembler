// Share links (web/src/share.ts): what goes into a link comes back out, and damaged or hostile links are
// rejected or cleaned up instead of reaching the simulator.
//
//     node --experimental-strip-types tests/test_share.mjs   (Node 22.6+; it loads the TypeScript module directly)
import { changedOptions, decodeShare, encodeShare, uniqueName } from "../web/src/share.ts";

const defaults = { model: "pipelined", forwarding: true, frames: 16, quantum: 100, scheduler: "rr" };
let passed = 0, failed = 0;
async function check(name, fn) {
  try {
    const problem = await fn();
    if (problem) { failed++; console.log(`  FAIL  ${name}\n        ${problem}`); }
    else { passed++; console.log(`  PASS  ${name}`); }
  } catch (e) {
    failed++;
    console.log(`  FAIL  ${name}\n        threw ${e}`);
  }
}
const rejects = async (text) => {
  try { await decodeShare(text, defaults); return "accepted"; } catch { return ""; }
};
const b64 = (s) => Buffer.from(s).toString("base64url");

const payload = {
  programs: [
    { name: "counter.asm", source: ".text\nli a0, 1   # ünïcödé ✓\nli a7, 10\necall\n", breakpoints: [2, 3] },
    { name: "summer.asm", source: ".text\n" + "addi t0, t0, 1\n".repeat(2000), breakpoints: [], nice: -5 },
  ],
  options: { quantum: 50, forwarding: false, scheduler: "cfs" },
  page: "processes",
  active: 1,
};

await check("round trip", async () => {
  const back = await decodeShare("#s=" + await encodeShare(payload), defaults);
  return JSON.stringify(back) === JSON.stringify(payload) ? "" : JSON.stringify(back).slice(0, 300);
});
await check("compressed: repetitive code makes a short link", async () => {
  const text = await encodeShare(payload);
  return text[0] === "z" && text.length < 1000 ? "" : `${text[0]}, ${text.length} characters`;
});
await check("uncompressed links decode too", async () => {
  const json = JSON.stringify({ v: 1, f: [["a.asm", ".text\nnop\n"]] });
  const back = await decodeShare("j" + b64(json), defaults);
  return back.programs[0].source === ".text\nnop\n" && !back.page ? "" : JSON.stringify(back);
});
await check("only the changed options are carried", async () => {
  const c = changedOptions({ ...defaults, frames: 4 }, defaults);
  return JSON.stringify(c) === '{"frames":4}' ? "" : JSON.stringify(c);
});
await check("unknown options and wrong types are dropped", async () => {
  const json = JSON.stringify({ v: 1, f: [["a", "x"]], o: { frames: "4", quantum: 7, evil: 1, __proto__x: 2, forwarding: 0, model: "single-cycle" } });
  const back = await decodeShare("j" + b64(json), defaults);
  return JSON.stringify(back.options) === '{"quantum":7,"model":"single-cycle"}' ? "" : JSON.stringify(back.options);
});
await check("names are trimmed, made unique and given a default", async () => {
  const json = JSON.stringify({ v: 1, f: [["a.asm", ""], ["a.asm", ""], [" ", ""], [42, ""], ["x".repeat(500), ""]] });
  const names = (await decodeShare("j" + b64(json), defaults)).programs.map((p) => p.name);
  return JSON.stringify(names) === JSON.stringify(["a.asm", "a-2.asm", "program3.asm", "program4.asm", "x".repeat(64)]) ? "" : JSON.stringify(names);
});
await check("at most 8 programs; bad breakpoints and pages are dropped", async () => {
  const json = JSON.stringify({ v: 1, f: Array.from({ length: 12 }, (_, i) => [`p${i}`, ""]), b: [[1, 1, -2, 2.5, "3", 4]], p: "<script>", a: 99 });
  const back = await decodeShare("j" + b64(json), defaults);
  return back.programs.length === 8 && JSON.stringify(back.programs[0].breakpoints) === "[1,4]" && !back.page && !back.active
    ? "" : JSON.stringify(back).slice(0, 300);
});
await check("nice values: kept when valid, dropped otherwise", async () => {
  const json = JSON.stringify({ v: 1, f: [["a", ""], ["b", ""], ["c", ""], ["d", ""], ["e", ""]], n: [19, -20, 20, 2.5, "3"] });
  const back = (await decodeShare("j" + b64(json), defaults)).programs.map((p) => p.nice ?? null);
  return JSON.stringify(back) === "[19,-20,null,null,null]" ? "" : JSON.stringify(back);
});
await check("damaged links are rejected", async () => {
  const good = await encodeShare(payload);
  const problems = [];
  for (const bad of ["", "z", "q" + good.slice(1), good.slice(0, good.length / 2), "z!!!", "j" + b64("{}"), "j" + b64('{"v":2,"f":[["a","b"]]}'),
    "j" + b64('{"v":1,"f":[]}'), "j" + b64("not json"), "j" + b64('{"v":1,"f":[[1,2]]}')]) {
    if (await rejects(bad)) problems.push(JSON.stringify(bad.slice(0, 20)));
  }
  return problems.length ? "accepted " + problems.join(", ") : "";
});
await check("a decompression bomb stops at 1 MiB", async () => {
  const huge = JSON.stringify({ v: 1, f: [["a", "x".repeat(8 << 20)]] });
  const stream = new Blob([huge]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bomb = "z" + Buffer.from(await new Response(stream).arrayBuffer()).toString("base64url");
  return bomb.length < 40000 && await rejects(bomb) === "" ? "" : `${bomb.length} characters, ${await rejects(bomb)}`;
});
await check("uniqueName", async () => {
  const taken = new Set(["a.asm", "a-2.asm", "b"]);
  const got = [uniqueName("a.asm", taken), uniqueName("b", taken), uniqueName("c.s", taken)];
  return JSON.stringify(got) === '["a-3.asm","b-2","c.s"]' ? "" : JSON.stringify(got);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
