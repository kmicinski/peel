// The live session, from this page's side (src/live.rs): who is here, who
// is driving, and the driver's moves as they happen.
//
//   await connect()      resolves once the session is known
//   live.me              who this page is: 0 is the host
//   live.session         { people: [[id, name]], driver, asking, link, terminals, fork, anonymous };
//                        fork is { file, hole, started, proposals } or null
//   live.proposing()     the path this page writes a copy of its own of, in a fork (a guest's), else null
//   live.host()  live.driving()  live.name(id)
//   live.leading()       this page is the one the others watch: the driver's, or the host's while Claude drives
//   live.send(message)   say something to the server
//   live.on.session(), .view(view), .edit(edit), .journal(event)   set by main.js

import { api } from "./api.js";

let socket;

export const live = {
  me: null,
  session: { people: [], driver: 0, asking: null, link: null, terminals: [], fork: null, anonymous: false },
  proposing: () => (live.me !== 0 && live.session.fork?.file) || null,
  on: { session() {}, view() {}, edit() {}, journal() {} },
  host: () => live.me === 0,
  driving: () => live.session.driver === live.me,
  leading: () => live.driving() || (live.host() && live.session.driver === "claude"),
  name: (id) => (id === "claude" ? "Claude" : live.session.people.find(([person]) => person === id)?.[1] ?? "someone"),
  send(message) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  },
};

export function connect() {
  return new Promise((resolve) => {
    socket = api.socket("live");
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if ("you" in message) {
        live.me = message.you;
        document.body.classList.toggle("guest", !live.host());
        // who this is, said again each time the page connects: the server keeps neither past a restart
        if (localStorage.getItem("peel.name")) live.send({ name: localStorage.getItem("peel.name") });
        if (localStorage.getItem("peel.id")) live.send({ id: localStorage.getItem("peel.id") });
        if (message.view) live.on.view(message.view);
      } else if (message.session) {
        live.session = message.session;
        live.on.session();
        resolve();
      } else if (message.from !== live.me) {
        // in a fork a guest is on a copy of their own: the driver's moves are not theirs to follow
        for (const kind of ["view", "edit", "journal"]) if (message[kind] && (kind === "journal" || !live.proposing())) live.on[kind](message[kind]);
      }
    };
    socket.onclose = () => setTimeout(connect, 1000);
  });
}
