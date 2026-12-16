// The explorer: the project's files as a tree, marked with git's status.

import { h } from "./dom.js";

// git status --porcelain=v2 --branch, read: { branch, upstream, ahead,
// behind, changes }, changes a Map from path to a letter: M modified, A
// added, D deleted, R renamed, U untracked (a path ending in / is a whole
// untracked directory).
export function gitInfo(porcelain) {
  const info = { branch: null, upstream: null, ahead: 0, behind: 0, changes: new Map() };
  for (const line of (porcelain ?? "").split("\n")) {
    const fields = line.split(" ");
    if (line.startsWith("# branch.head")) info.branch = fields[2];
    else if (line.startsWith("# branch.upstream")) info.upstream = fields[2];
    else if (line.startsWith("# branch.ab")) [info.ahead, info.behind] = [Number(fields[2]), -Number(fields[3])];
    else if (fields[0] === "?") info.changes.set(fields.slice(1).join(" "), "U");
    else if ("12u".includes(fields[0]) && fields[0]) {
      const path = fields.slice({ 1: 8, 2: 9, u: 10 }[fields[0]]).join(" ").split("\t")[0];
      info.changes.set(path, fields[1].replace(".", "")[0]);
    }
  }
  return info;
}

const closed = new Set(); // the directories folded shut

// Draw `files` (the server's [[path, mtime]], directories ending in /)
// into `element`, without the first `skip` directories of each path: the
// tree of a project inside the workspace starts at the project.
// open(path) on a click; menu(path, event) on a right click.
export function renderFiles(element, files, { skip = 0, changes, active, open, menu }) {
  const draw = () => renderFiles(element, files, { skip, changes, active, open, menu });
  const hidden = (path) => [...closed].some((directory) => path.startsWith(directory) && path !== directory);
  const mark = (path) => changes.get(path) ?? [...changes].find(([changed]) => changed.endsWith("/") && path.startsWith(changed))?.[1] ?? "";
  element.replaceChildren(...files.filter(([path]) => !hidden(path)).map(([path]) => {
    const directory = path.endsWith("/");
    const parts = path.replace(/\/$/, "").split("/");
    const status = directory ? "" : mark(path);
    return h("div", {
      className: `entry ${status}${path === active ? " active" : ""}`,
      style: `padding-left:${8 + 12 * (parts.length - 1 - skip)}px`,
      title: path,
      onclick: () => (directory ? (closed.delete(path) || closed.add(path), draw()) : open(path)),
      oncontextmenu: (event) => menu(path, event),
    },
    h("span", { className: "twist" }, directory ? (closed.has(path) ? "▸" : "▾") : ""),
    h("span", { className: "name" }, parts.at(-1)),
    h("span", { className: "badge" }, status));
  }));
}
