// The editor's switches, each remembered across visits:
//   settings.emacs.on, settings.emacs.set(on), settings.emacs.listeners

export const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

function toggle(key, initial) {
  const stored = localStorage.getItem(`peel.${key}`);
  return {
    on: stored === null ? initial : stored === "on",
    listeners: new Set(),
    set(on) {
      this.on = on;
      localStorage.setItem(`peel.${key}`, on ? "on" : "off");
      for (const listener of this.listeners) listener(on);
    },
  };
}

export const settings = {
  // Emacs keys take Control, which is free on a Mac; elsewhere it is copy, paste and save
  emacs: toggle("emacs", MAC),
  paredit: toggle("paredit", true),
  dark: toggle("dark", matchMedia("(prefers-color-scheme: dark)").matches),
};
