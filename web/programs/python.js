// python3, in the browser: a worker that browser.js runs as a program.
// Python here is Pyodide, CPython compiled to WebAssembly, fetched from its
// CDN the first time and kept by the browser after. It runs what the real
// one runs:
//   python3 FILE ARGS…    python3 -m MODULE ARGS…    python3 -c CODE
//   python3 [-i FILE]     a session, after FILE if one is given
// A module that is not there (pytest, say) is installed from PyPI first.
// The project's files are copied in, and what the program writes is copied
// back. There is no input(): a page cannot wait on the keyboard.

import { loadPyodide } from "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs";

const HOME = "/project";
let typed = null; // takes the line being waited for

const line = () => new Promise((resolve) => {
  typed = resolve;
  postMessage({ read: true });
});

// Run by Python: main(argv) is the exit code, and leaves the program's names for a session.
const MAIN = `
import os, runpy, sys, traceback
sys.dont_write_bytecode = True
sys.path.insert(0, "")

names = {"__name__": "__main__"}

def main(argv):
    global names
    kind, rest = (argv[0], argv[1:]) if argv and argv[0] in ("-m", "-c", "-i") else ("", argv)
    sys.argv = rest if kind != "-c" else ["-c"] + rest[1:]
    try:
        if kind == "-m":
            # no cache directory: it would be copied back into the project
            sys.argv[1:1] = ["-p", "no:cacheprovider"] if rest[0] == "pytest" else []
            runpy.run_module(rest[0], run_name="__main__", alter_sys=True)
        elif kind == "-c":
            exec(rest[0], names)
        elif rest:
            names = runpy.run_path(rest[0], run_name="__main__")
        return 0
    except SystemExit as exit:
        return exit.code if isinstance(exit.code, int) else int(exit.code is not None)
    except BaseException:
        traceback.print_exc()
        return 1

def written(before):
    found = {}
    for directory, directories, names in os.walk("${HOME}"):
        directories[:] = [name for name in directories if name != "__pycache__"]
        for name in names:
            path = os.path.join(directory, name)
            try:
                text = open(path, encoding="utf-8").read()
            except (OSError, UnicodeDecodeError):
                continue
            if before.get(path[len("${HOME}") + 1:]) != text:
                found[path[len("${HOME}") + 1:]] = text
    return found
`;

onmessage = async ({ data }) => {
  if ("line" in data) return typed(data.line);
  const { argv, cwd, files } = data;
  const python = await loadPyodide();
  const decoder = new TextDecoder();
  const write = (bytes) => {
    postMessage({ out: decoder.decode(bytes, { stream: true }) });
    return bytes.length;
  };
  python.setStdout({ write });
  python.setStderr({ write });
  python.setStdin({ error: true });
  for (const [path, text] of Object.entries(files)) {
    python.FS.mkdirTree(`${HOME}/${path}`.replace(/\/[^/]*$/, ""));
    python.FS.writeFile(`${HOME}/${path}`, text);
  }
  python.FS.mkdirTree(`${HOME}/${cwd}`);
  python.FS.chdir(`${HOME}/${cwd}`);
  python.runPython(MAIN);

  // what the program imports that Pyodide ships, and the module asked for by -m
  const [flag, first] = argv.slice(1);
  if (flag && !flag.startsWith("-")) await python.loadPackagesFromImports(files[cwd ? `${cwd}/${flag}` : flag] ?? "");
  if (flag === "-m" && !python.runPython(`import importlib.util; importlib.util.find_spec(${JSON.stringify(first)}) is not None`)) {
    await python.loadPackage("micropip");
    await python.pyimport("micropip").install(first);
  }

  const code = python.globals.get("main")(python.toPy(argv.slice(1)));
  const made = python.globals.get("written")(python.toPy(files)).toJs({ dict_converter: Object.fromEntries });
  if (Object.keys(made).length) postMessage({ write: made });
  if (argv.length > 1 && flag !== "-i") return postMessage({ exit: code });

  // a session: a line at a time, each to the console that python3 -i gives
  const session = python.runPython("import code; code.InteractiveConsole(names)");
  for (let more = false; ;) {
    postMessage({ out: more ? "... " : ">>> " });
    try {
      more = session.push(await line());
    } catch {
      return postMessage({ exit: 0 }); // exit() or quit()
    }
  }
};
