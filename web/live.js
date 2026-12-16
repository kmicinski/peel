// The live session, from this page's side (src/live.rs): who is here, who
// is driving, and the driver's moves as they happen.
//
//   await connect()      resolves once the session is known
//   live.me              who this page is: 0 is the host
//   live.id              a guest's four-digit ID, where the session is a class (given at the door)
//   live.session         { people: [[id, name]], driver, asking, link, open, terminals, fork, peels, anonymous };
//                        open says whether the link lets anyone in; fork is { file, hole, prompt, peel,
//                        started, proposals, writing } or null; peels is the last fork's number
//   live.proposing()     the path this page writes a copy of its own of, in a fork (a guest's), else null
//   live.host()  live.driving()  live.name(id)
//   live.leading()       this page is the one the others watch: the driver's, or the host's while Claude drives
//   live.send(message)   say something to the server
//   live.on.session(), .view(view), .edit(edit), .point(point), .journal(event)   set by main.js
//   live.on.over()       the host closed the session, and this guest is out of it

import { api } from "./api.js";

let socket;

export const live = {
  me: null,
  id: null,
  session: { people: [], driver: 0, asking: null, link: null, open: false, terminals: [], fork: null, peels: 0, anonymous: false },
  proposing: () => (live.me !== 0 && live.session.fork?.file) || null,
  on: { session() {}, view() {}, edit() {}, point() {}, journal() {}, over() {} },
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
    let last = null; // the view the server said on connecting, until the session is known
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if ("you" in message) {
        live.me = message.you;
        document.body.classList.toggle("guest", !live.host());
        // their name, said again each time the page connects: the server does not keep it past a restart
        if (localStorage.getItem("peel.name")) live.send({ name: localStorage.getItem("peel.name") });
        // their ID the server has, from the door: kept here only to offer there next time
        live.id = message.id ?? null;
        if (live.id) localStorage.setItem("peel.id", live.id);
        last = message.view;
      } else if (message.session) {
        live.session = message.session;
        live.on.session();
        // where the one the others watch was when this page came: not for that one, who is where they mean to be
        if (last && !live.leading()) live.on.view(last);
        last = null;
        resolve();
      } else if (message.over) {
        socket.onclose = null;
        live.on.over();
      } else if (message.from !== live.me) {
        // in a fork a guest is on a copy of their own: the driver's moves are not theirs to follow
        for (const kind of ["view", "edit", "point", "journal"]) if (message[kind] && (kind === "journal" || !live.proposing())) live.on[kind](message[kind]);
      }
    };
    socket.onclose = () => setTimeout(connect, 1000);
  });
}
