// github.js against a GitHub that lives in this file: the endpoints sync
// uses, kept in memory.   node tests/github.test.mjs

import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const kept = new Map();
globalThis.localStorage = { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, String(value)), removeItem: (key) => kept.delete(key) };
const { merge, sync } = await import("../web/github.js");

// ---- the GitHub in this file ----

const sha = (text) => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");
const repos = new Map(); // "owner/name" -> { files: Map path -> text, commit: n, trees: Map id -> files }
const gists = new Map(); // id -> Map name -> text
const calls = [];

function github(method, path, body) {
  calls.push(`${method} ${path}`);
  const [, repo, rest] = path.match(/^\/repos\/([^/]+\/[^/]+)(.*)$/) ?? [];
  const at = repos.get(repo);
  if (path === "/user") return { login: "ana" };
  if (path === "/user/repos") {
    repos.set(`ana/${body.name}`, { files: new Map([["README.md", `# ${body.name}\n`]]), commit: 1, trees: new Map() });
    return { full_name: `ana/${body.name}`, default_branch: "main" };
  }
  if (path === "/gists") {
    gists.set("abc123", new Map(Object.entries(body.files).map(([name, { content }]) => [name, content])));
    return { id: "abc123" };
  }
  if (path.startsWith("/gists/")) {
    const files = gists.get(path.slice(7));
    for (const [name, change] of Object.entries(body?.files ?? {})) {
      assert.notEqual(change?.content, "", "a gist refuses an empty file");
      if (change) files.set(name, change.content);
      else files.delete(name);
    }
    return { description: "snippet", files: Object.fromEntries([...files].map(([name, content]) => [name, { content }])) };
  }
  if (!at) return null;
  if (rest === "") return { full_name: repo, default_branch: "main" };
  if (rest === "/git/ref/heads/main") return { object: { sha: `commit${at.commit}` } };
  if (rest.startsWith("/git/trees/")) return { sha: `tree${at.commit}`, tree: [...at.files].map(([file, text]) => ({ path: file, type: "blob", mode: "100644", sha: sha(text) })) };
  if (rest.startsWith("/git/blobs/")) {
    const text = [...at.files.values()].find((candidate) => sha(candidate) === rest.slice(11));
    return { content: Buffer.from(text === "BINARY" ? Buffer.from([0xff, 0xfe, 0x00]) : Buffer.from(text)).toString("base64") };
  }
  if (rest === "/git/trees") {
    const files = new Map(at.files);
    for (const entry of body.tree) {
      if (entry.sha === null) files.delete(entry.path);
      else files.set(entry.path, entry.content);
    }
    at.trees.set(`made${at.trees.size}`, files);
    return { sha: `made${at.trees.size - 1}` };
  }
  if (rest === "/git/commits") return { sha: body.tree };
  if (rest === "/git/refs/heads/main") {
    at.files = at.trees.get(body.sha);
    at.commit++;
    return {};
  }
  return null;
}

globalThis.fetch = async (url, { method = "GET", body } = {}) => {
  const found = github(method, url.replace("https://api.github.com", ""), body && JSON.parse(body));
  return { ok: found !== null, status: found === null ? 404 : 200, statusText: "Not Found", json: async () => found ?? { message: "Not Found" } };
};

// ---- a project, and a person answering ----

function project(name, files) {
  const here = new Map(Object.entries(files));
  return { here, id: name, name, list: async () => [...here.keys()], read: async (path) => here.get(path), write: async (path, text) => here.set(path, text), remove: async (path) => here.delete(path) };
}
const said = [];
const person = (...answers) => ({ say: (text) => said.push(text), ask: async () => answers.shift() ?? null });
const same = (map, object, why) => assert.deepEqual(Object.fromEntries(map), object, why);
let passed = 0;
async function check(name, body) {
  await body();
  passed++;
  console.log(`ok ${name}`);
}

// ---- merge ----

await check("merge tells a change here from a change there", () => {
  const base = new Map([["same", 1], ["mine", 1], ["theirs", 1], ["both", 1], ["gone here", 1], ["gone there", 1], ["gone here, changed there", 1], ["gone there, changed here", 1]]);
  const mine = new Map([["same", 1], ["mine", 2], ["theirs", 1], ["both", 2], ["gone there", 1], ["gone there, changed here", 2], ["new here", 5], ["same new", 7]]);
  const theirs = new Map([["same", 1], ["mine", 1], ["theirs", 3], ["both", 3], ["gone here", 1], ["gone here, changed there", 3], ["new there", 6], ["same new", 7]]);
  const todo = merge(base, mine, theirs);
  assert.deepEqual(todo.pull.sort(), ["gone here, changed there", "gone there", "new there", "theirs"]);
  assert.deepEqual(todo.push.sort(), ["gone here", "gone there, changed here", "mine", "new here"]);
  assert.deepEqual(todo.clash, ["both"]);
});

// ---- a repository ----

const work = project("interp", { "main.py": "print(1)\n", "lib/util.py": "x = 1\n" });

await check("the first sync asks for a token and a place, makes the repository, and sends everything", async () => {
  assert.equal(await sync(work, person("a-token", "ana/interp")), "repo=ana/interp");
  same(repos.get("ana/interp").files, { "README.md": "# interp\n", "main.py": "print(1)\n", "lib/util.py": "x = 1\n" });
  assert.equal(work.here.get("README.md"), "# interp\n", "what was there comes here");
  assert.equal(kept.get("peel.github"), "a-token");
});

await check("a second sync has nothing to do, and asks nothing", async () => {
  calls.length = 0;
  await sync(work, person());
  assert.ok(!calls.some((call) => /^(POST|PATCH|PUT)/.test(call)), calls.join(", "));
});

await check("changes on both sides, in different files, cross", async () => {
  work.here.set("main.py", "print(2)\n");
  work.here.set("new.py", "");
  repos.get("ana/interp").files.set("lib/util.py", "x = 2\n").set("notes.md", "hi\n");
  await sync(work, person());
  same(work.here, { "main.py": "print(2)\n", "lib/util.py": "x = 2\n", "README.md": "# interp\n", "new.py": "", "notes.md": "hi\n" });
  same(repos.get("ana/interp").files, Object.fromEntries(work.here));
});

await check("a file deleted on one side goes on the other", async () => {
  work.here.delete("new.py");
  repos.get("ana/interp").files.delete("notes.md");
  await sync(work, person());
  same(work.here, { "main.py": "print(2)\n", "lib/util.py": "x = 2\n", "README.md": "# interp\n" });
  same(repos.get("ana/interp").files, Object.fromEntries(work.here));
});

await check("a file changed on both sides keeps mine, with theirs beside it", async () => {
  work.here.set("main.py", "print('mine')\n");
  repos.get("ana/interp").files.set("main.py", "print('theirs')\n");
  await sync(work, person());
  assert.equal(work.here.get("main.py"), "print('mine')\n");
  assert.equal(work.here.get("main.py.from-github"), "print('theirs')\n");
  same(repos.get("ana/interp").files, Object.fromEntries(work.here));
});

await check("what is not text there is left alone on both sides", async () => {
  repos.get("ana/interp").files.set("logo.png", "BINARY");
  await sync(work, person());
  await sync(work, person());
  assert.ok(!work.here.has("logo.png"));
  assert.ok(repos.get("ana/interp").files.has("logo.png"));
});

// ---- a gist ----

const snippet = project("snippet", { "fact.rkt": "#lang racket\n", "empty.py": "" });

await check("a flat project can be a gist, less its empty files", async () => {
  assert.equal(await sync(snippet, person("a secret gist: whoever has its link can see it")), "gist=abc123");
  same(gists.get("abc123"), { "fact.rkt": "#lang racket\n" });
});

await check("a gist syncs both ways", async () => {
  snippet.here.set("fact.rkt", "#lang racket\n(define x 1)\n");
  gists.get("abc123").set("notes.md", "from the web\n");
  await sync(snippet, person());
  same(gists.get("abc123"), { "fact.rkt": "#lang racket\n(define x 1)\n", "notes.md": "from the web\n" });
  assert.equal(snippet.here.get("notes.md"), "from the web\n");
});

await check("a gist refuses a project that has grown directories", async () => {
  snippet.here.set("tests/test_fact.rkt", "#lang racket\n");
  await assert.rejects(sync(snippet, person()), /cannot hold directories/);
});

console.log(`${passed} passed`);
