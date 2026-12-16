#!/bin/sh
# Fetch the editor's two third-party pieces, Monaco and xterm.js, into
# web/vendor. The result is committed, so a checkout builds without npm.
#
# With PUFFIN=/path/to/puffin-lang it also takes Puffin's browser engine
# from that checkout (after its tools/gen-web-vm.sh): the two modules that
# run the VM, the VM itself, and the compiler as bytecode.
#
# With RACKET=WORK it also takes Racket for WebAssembly as
# tools/racket-wasm.sh WORK built it: the runtime, its collections, the
# worker that starts it, and the licences of what it is made of.
set -e
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
(cd "$tmp" && npm pack --silent monaco-editor@0.52.2 @xterm/xterm@5.5.0 @xterm/addon-fit@0.10.0 >/dev/null
 for archive in *.tgz; do mkdir "${archive%.tgz}" && tar -xzf "$archive" -C "${archive%.tgz}"; done)
rm -rf vendor/monaco vendor/xterm
mkdir -p vendor/monaco vendor/xterm
cp -R "$tmp"/monaco-editor-*/package/min/vs vendor/monaco/vs
cp "$tmp"/monaco-editor-*/package/LICENSE vendor/monaco/
rm -f vendor/monaco/vs/nls.messages.*.js   # the translations: English only
cp "$tmp"/xterm-xterm-*/package/lib/xterm.js "$tmp"/xterm-xterm-*/package/css/xterm.css "$tmp"/xterm-xterm-*/package/LICENSE vendor/xterm/
cp "$tmp"/xterm-addon-fit-*/package/lib/addon-fit.js vendor/xterm/
if [ -n "${PUFFIN:-}" ]; then
  rm -rf vendor/puffin
  mkdir -p vendor/puffin/engine
  cp "$PUFFIN"/web/src/engine/vm-engine.js "$PUFFIN"/web/src/engine/wasi-shim.js vendor/puffin/engine/
  cp "$PUFFIN"/web/public/puffin-vm.wasm "$PUFFIN"/web/public/puffin-vm-repl.wasm "$PUFFIN"/web/public/puffincc.pbc "$PUFFIN"/LICENSE vendor/puffin/
fi
if [ -n "${RACKET:-}" ]; then
  rm -rf vendor/racket
  cp -R "$RACKET/racket-wasm/apps/peel/dist" vendor/racket
fi
