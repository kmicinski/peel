// The little of the DOM everything shares.

// <tag> with properties and children: h("button", { onclick }, "Run")
export function h(tag, props = {}, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children.flat().filter((child) => child != null && child !== false));
  return element;
}

// The value of the stylesheet's --name (style.css holds the one palette).
export const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

// A menu at the pointer: items are [label, action]; a click anywhere closes it.
export function menu(event, items) {
  event.preventDefault();
  const box = h("div", { className: "menu", style: `left:${event.clientX}px;top:${event.clientY}px` },
    items.map(([label, action]) => h("div", { onclick: action }, label)));
  document.body.append(box);
  box.style.left = `${Math.min(event.clientX, innerWidth - box.offsetWidth - 8)}px`; // all of it on the page
  setTimeout(() => addEventListener("click", () => box.remove(), { once: true }));
}

// One input for every question: which of `items` (filtered as you type),
// or a line of text, with a `note` under it. With `free`, what is typed
// answers when no item matches it. A `secret` is not shown as it is typed.
// Resolves to the answer, or null when dismissed; with `blank`, Enter on
// nothing answers "", for a question that need not be answered.
export function ask({ placeholder = "", value = "", items = null, note = "", free = false, secret = false, blank = false }) {
  const box = document.getElementById("palette");
  const [input, list] = box.children;
  return new Promise((resolve) => {
    let shown = [];
    let chosen = 0;
    const done = (answer) => {
      input.onblur = input.oninput = input.onkeydown = null;
      box.hidden = true;
      resolve(answer);
    };
    const render = () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = (items ?? []).filter((item) => words.every((word) => item.toLowerCase().includes(word))).slice(0, 60);
      chosen = Math.min(chosen, Math.max(0, shown.length - 1));
      list.replaceChildren(...(note ? [h("li", {}, note)] : []), ...shown.map((item, i) =>
        h("li", { className: i === chosen ? "chosen" : "", onmousedown: () => done(item) }, item)));
      list.children[chosen]?.scrollIntoView({ block: "nearest" });
    };
    Object.assign(input, { placeholder, value, type: secret ? "password" : "text" });
    box.hidden = false;
    input.focus();
    input.select();
    render();
    input.oninput = () => { chosen = 0; render(); };
    input.onblur = () => done(null);
    input.onkeydown = (event) => {
      if (event.key === "Escape") done(null);
      else if (event.key === "Enter") done((items && shown[chosen]) ?? (items && !free ? null : input.value.trim() || (blank ? "" : null)));
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        chosen = (chosen + (event.key === "ArrowDown" ? 1 : shown.length - 1)) % Math.max(1, shown.length);
        render();
      }
    };
  });
}
