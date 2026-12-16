// GitHub from the page, with no git and no server: a project kept in step
// with a repository or a gist of the person's own, through GitHub's API.
// A gist holds a flat handful of files, so a snippet can be one; anything
// with directories is a repository.
//
//   sync(work, io)     both ways, between the project and its place on
//                      GitHub, asked for the first time
//   fetched(what)      { name, files: { path: text } } of a public gist or
//                      repository: "gist:ID", "OWNER/REPO", or its address
//   merge(base, mine, theirs)   what a sync has to do (below)
//
// work is the project: { id, name, list(), read(path), write(path, text),
// remove(path) }. io is { say(text), ask(question) }.
//
// GitHub gives a page no way to sign in without a server, so the person
// pastes a token they made there. It stays in this browser (localStorage)
// and goes only to api.github.com. Per project, also there: where it
// syncs, and each file's hash as of the last sync, the base that tells a
// change here from a change there. Nothing merges inside a file: one
// changed both ways is kept as it is here, with GitHub's beside it.

const TOKEN = "peel.github";
const encoder = new TextEncoder();
const binary = (text) => text.includes("\0") || text.includes("�");

async function call(method, path, body) {
  const token = localStorage.getItem(TOKEN);
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: { Accept: "application/vnd.github+json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  if (response.status === 401) localStorage.removeItem(TOKEN); // a token gone stale: asked for again next time
  if (!response.ok) {
    const { message = response.statusText } = await response.json().catch(() => ({}));
    throw Object.assign(new Error(`GitHub: ${message} (${method} ${path})`), { status: response.status });
  }
  return response.json();
}

// git's name for a file with this text.
async function hash(text) {
  const data = encoder.encode(text);
  const digest = await crypto.subtle.digest("SHA-1", new Uint8Array([...encoder.encode(`blob ${data.length}\0`), ...data]));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const base64 = (text) => btoa(Array.from(encoder.encode(text), (byte) => String.fromCharCode(byte)).join(""));
// null for what is not text
function text64(encoded) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(encoded.replace(/\s/g, "")), (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

// base, mine and theirs are Maps from path to hash: the files as of the
// last sync, here, and on GitHub. Answers the paths to pull (take theirs,
// or delete), to push (send mine, or delete there), and that clash.
export function merge(base, mine, theirs) {
  const todo = { pull: [], push: [], clash: [] };
  for (const path of new Set([...base.keys(), ...mine.keys(), ...theirs.keys()])) {
    const [was, here, there] = [base.get(path), mine.get(path), theirs.get(path)];
    if (here === there) continue;
    if (here === was) todo.pull.push(path);
    else if (there === was || there === undefined) todo.push.push(path); // deleted there, changed here: mine stays
    else if (here === undefined) todo.pull.push(path); // deleted here, changed there: theirs comes back
    else todo.clash.push(path);
  }
  return todo;
}

// ---- A repository ---------------------------------------------------------

// The files of a repository's branch: [the commit, the tree, Map path -> { sha, mode }].
async function tree(repo, branch) {
  const commit = (await call("GET", `/repos/${repo}/git/ref/heads/${branch}`)).object.sha;
  const listing = await call("GET", `/repos/${repo}/git/trees/${commit}?recursive=1`);
  return [commit, listing.sha, new Map(listing.tree.filter((entry) => entry.type === "blob").map((entry) => [entry.path, entry]))];
}

const blob = async (repo, sha) => text64((await call("GET", `/repos/${repo}/git/blobs/${sha}`)).content);

const repository = (repo, branch) => ({
  address: `https://github.com/${repo}`,
  link: `repo=${repo}`,
  async theirs() {
    [this.commit, this.root, this.entries] = await tree(repo, branch).catch(async (error) => {
      if (error.status !== 409) throw error;
      // an empty repository has no branch to add to: a first file makes one
      await call("PUT", `/repos/${repo}/contents/.gitignore`, { message: "Peel sync", content: base64("target/\ncompiled/\n__pycache__/\n") });
      return tree(repo, branch);
    });
    return new Map([...this.entries].map(([path, { sha }]) => [path, sha]));
  },
  take: (path, sha) => blob(repo, sha),
  async give(changes) {
    const entries = changes.map(([path, text]) => ({ path, type: "blob", mode: this.entries.get(path)?.mode ?? "100644", ...(text === null ? { sha: null } : { content: text }) }));
    const made = await call("POST", `/repos/${repo}/git/trees`, { base_tree: this.root, tree: entries });
    const commit = await call("POST", `/repos/${repo}/git/commits`, { message: "Peel sync", tree: made.sha, parents: [this.commit] });
    await call("PATCH", `/repos/${repo}/git/refs/heads/${branch}`, { sha: commit.sha });
  },
});

// ---- A gist ---------------------------------------------------------------

const gist = (id) => ({
  address: `https://gist.github.com/${id}`,
  link: `gist=${id}`,
  flat: true,
  async theirs() {
    this.files = await gistFiles(await call("GET", `/gists/${id}`));
    return new Map(await Promise.all(Object.entries(this.files).map(async ([name, text]) => [name, await hash(text)])));
  },
  take(name) { return this.files[name]; },
  give: (changes) => call("PATCH", `/gists/${id}`, { files: Object.fromEntries(changes.map(([name, text]) => [name, text === null ? null : { content: text }])) }),
});

// A gist's files as { name: text }; a long one comes cut short, with where the rest is.
async function gistFiles({ files }) {
  const texts = await Promise.all(Object.values(files).map((file) => (file.truncated ? fetch(file.raw_url).then((response) => response.text()) : file.content)));
  return Object.fromEntries(Object.keys(files).map((name, i) => [name, texts[i]]));
}

// ---- Sync -----------------------------------------------------------------

// Where the project goes, asked once, and made there if it is new: the
// record kept of it, { repo, branch } or { gist }, with the base if files went.
async function place(work, io, texts) {
  if (!localStorage.getItem(TOKEN)) {
    const token = await io.ask({
      placeholder: "A GitHub token, to sync as you (kept in this browser only)",
      secret: true,
      note: "Make one at github.com/settings/personal-access-tokens/new. Repository access: the repositories to sync with. Permissions: Contents, read and write; Gists, read and write, to publish snippets; Administration, read and write, only if Peel should create repositories for you.",
    });
    if (!token) return null;
    localStorage.setItem(TOKEN, token);
  }
  const { login } = await call("GET", "/user");
  // a gist is flat, and refuses an empty file
  const full = [...texts].filter(([, text]) => text);
  const flat = full.length && ![...texts.keys()].some((path) => path.includes("/"));
  const gists = flat ? { "a secret gist: whoever has its link can see it": false, "a public gist": true } : {};
  const where = await io.ask({
    placeholder: "Where on GitHub? Pick, or type another repository as owner/name",
    items: [`${login}/${work.name}`, ...Object.keys(gists)],
    note: "A repository that is not there yet is made, private.",
    free: true,
  });
  if (!where) return null;
  if (where in gists) {
    const made = await call("POST", "/gists", { description: work.name, public: gists[where], files: Object.fromEntries(full.map(([name, text]) => [name, { content: text }])) });
    return { gist: made.id, base: Object.fromEntries(await Promise.all(full.map(async ([name, text]) => [name, await hash(text)]))) };
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(where)) throw new Error(`${where} is not a repository's owner/name`);
  const about = await call("GET", `/repos/${where}`).catch((error) => {
    if (error.status !== 404 || where.split("/")[0] !== login) throw error;
    io.say(`making the private repository ${where}\n`);
    return call("POST", "/user/repos", { name: where.split("/")[1], private: true, auto_init: true });
  });
  return { repo: about.full_name, branch: about.default_branch };
}

// Answers how to open the project from its place on GitHub: "gist=ID" or "repo=OWNER/NAME".
export async function sync(work, io) {
  const key = `${TOKEN}:${work.id}`;
  const [mine, texts] = [new Map(), new Map()];
  for (const path of await work.list()) {
    const text = await work.read(path);
    if (binary(text)) continue; // read as text, it would go back broken: left alone
    texts.set(path, text);
    mine.set(path, await hash(text));
  }
  const record = JSON.parse(localStorage.getItem(key)) ?? await place(work, io, texts);
  if (!record) return io.say("not synced\n");
  localStorage.setItem(key, JSON.stringify(record));
  const remote = record.gist ? gist(record.gist) : repository(record.repo, record.branch);
  if (remote.flat && [...mine.keys()].some((path) => path.includes("/"))) throw new Error("A gist cannot hold directories. Forget where this project syncs (the Sync menu), then sync it to a repository.");
  io.say(`syncing with ${remote.address}\n`);

  const theirs = await remote.theirs();
  // what is not text there was left alone before, and still is
  record.skipped = (record.skipped ?? []).filter((path) => theirs.has(path) && !mine.has(path));
  for (const path of record.skipped) theirs.delete(path);
  const { pull, push, clash } = merge(new Map(Object.entries(record.base ?? {})), mine, theirs);
  for (const path of pull) {
    const text = theirs.has(path) ? await remote.take(path, theirs.get(path)) : undefined;
    if (text === null) {
      record.skipped.push(path);
      continue;
    }
    if (text === undefined) await work.remove(path);
    else await work.write(path, text);
    if (text === undefined) mine.delete(path);
    else mine.set(path, theirs.get(path));
    io.say(`  ${text === undefined ? "deleted" : "↓"} ${path}\n`);
  }
  for (const path of clash) {
    const [beside, text] = [`${path}.from-github`, await remote.take(path, theirs.get(path))];
    if (text !== null) {
      await work.write(beside, text);
      texts.set(beside, text);
      mine.set(beside, await hash(text));
      push.push(beside);
      io.say(`  ${path} changed here and on GitHub: yours is kept, and GitHub's is ${beside}\n`);
    }
    push.push(path);
  }
  const sent = push.filter((path) => !(remote.flat && texts.get(path) === ""));
  if (sent.length) await remote.give(sent.map((path) => [path, texts.get(path) ?? null]));
  for (const path of sent) io.say(`  ${texts.has(path) ? "↑" : "deleted there:"} ${path}\n`);
  for (const path of push) if (!sent.includes(path)) mine.delete(path);
  record.base = Object.fromEntries(mine);
  localStorage.setItem(key, JSON.stringify(record));
  io.say(`${sent.length + pull.length ? "synced" : "nothing to sync"}: ${remote.address}\n`);
  return remote.link;
}

// Forget where a project syncs, so that the next sync asks.
export const forget = (work) => localStorage.removeItem(`${TOKEN}:${work.id}`);

// ---- Opening what is public ----------------------------------------------

export async function fetched(what) {
  const id = what.match(/^(?:gist:|https:\/\/gist\.github\.com\/(?:[^/]+\/)?)([0-9a-f]+)\/?$/)?.[1];
  if (id) {
    const found = await call("GET", `/gists/${id}`);
    return { name: found.description || `gist-${id.slice(0, 7)}`, files: await gistFiles(found) };
  }
  const repo = what.match(/^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1];
  if (!repo) throw new Error(`${what} is not a gist or a repository on GitHub`);
  const { default_branch: branch } = await call("GET", `/repos/${repo}`);
  const [commit, , entries] = await tree(repo, branch);
  // signed in, through the API, which knows the token; else as anyone, from where GitHub serves files
  const read = localStorage.getItem(TOKEN)
    ? (path, { sha }) => blob(repo, sha)
    : (path) => fetch(`https://raw.githubusercontent.com/${repo}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`).then((response) => response.text());
  const texts = await Promise.all([...entries].map(([path, entry]) => read(path, entry)));
  const files = Object.fromEntries([...entries.keys()].map((path, i) => [path, texts[i]]).filter(([, text]) => text !== null && !binary(text)));
  return { name: repo.split("/")[1], files };
}
