// What Peel stands on, as functions. Peel has two homes. Started as `peel`
// on your own computer, this is the server's API (src/server.rs), and
// api.local is true. Opened as a plain web page there is no server, and
// browser.js does the same work inside the page. Nothing else in the page
// knows which it is, except to leave out what only one of them has.
// Paths are relative to the project, with `/` between the parts.

const url = (route, params = {}) => `api/${route}?${new URLSearchParams(params)}`;

async function request(route, params, options) {
  const response = await fetch(url(route, params), options);
  if (!response.ok) throw Object.assign(new Error(await response.text()), { status: response.status });
  return response;
}

const server = {
  local: true,
  socket: (route, params) => new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/${url(route, params)}`),
  terminal: (method, params) => request("pty", params, { method }),
  // open the session to others: answers the link to join by, and under it anything to say of it
  share: () => request("share", {}, { method: "POST" }).then((response) => response.text()),
  // close it: the link lets nobody in, and every guest is out
  unshare: () => request("share", {}, { method: "DELETE" }),
  // a guest corrects the four-digit ID they gave at the door; refused with the reason
  identify: (id) => request("id", { id }, { method: "POST" }),
  // what guests have proposed in a fork, for the host: { revision, proposals: [[guest, who, text, bonus]] },
  // the proposals left out when `since` is still the revision
  proposals: (since = "") => request("proposals", { since }).then((response) => response.json()),
  // the fork a guest is in: { file, hole, base, started, proposal }, or null
  fork: () => request("fork").then((response) => response.json()),
  // the host marks guest's proposal for a bonus, or unmarks it
  bonus: (guest, on) => request("bonus", { guest, on }, { method: "POST" }),
  // where to download the attendance record from, summed up as CSV
  attendance: url("attendance"),
  state: () => request("state").then((response) => response.json()),
  read: (path) => request("file", { path }).then((response) => response.text()),
  // answers the file's new modification time
  write: (path, text) => request("file", { path }, { method: "PUT", body: text }).then((response) => response.text()).then(Number),
  remove: (path) => request("file", { path }, { method: "DELETE" }),
  rename: (from, to) => request("rename", { from, to }, { method: "POST" }),
  journal: (event) => request("journal", {}, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(event) }),
  // where to download the directory `path` from, zipped with the journal
  zip: async (path) => url("zip", { path }),
};

// only peel answers this with JSON: a static host has no such page
const served = await fetch(url("state")).then((response) => response.headers.get("content-type") === "application/json", () => false);

export const api = served ? server : (await import("./browser.js")).browser;
