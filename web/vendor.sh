#!/bin/sh
# Fetch the editor's two third-party pieces, Monaco and xterm.js, into
# web/vendor. The result is committed, so a checkout builds without npm.
set -e
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
(cd "$tmp" && npm pack --silent monaco-editor@0.52.2 @xterm/xterm@5.5.0 @xterm/addon-fit@0.10.0 >/dev/null
 for archive in *.tgz; do mkdir "${archive%.tgz}" && tar -xzf "$archive" -C "${archive%.tgz}"; done)
rm -rf vendor
mkdir -p vendor/monaco vendor/xterm
cp -R "$tmp"/monaco-editor-*/package/min/vs vendor/monaco/vs
cp "$tmp"/monaco-editor-*/package/LICENSE vendor/monaco/
rm -f vendor/monaco/vs/nls.messages.*.js   # the translations: English only
cp "$tmp"/xterm-xterm-*/package/lib/xterm.js "$tmp"/xterm-xterm-*/package/css/xterm.css "$tmp"/xterm-xterm-*/package/LICENSE vendor/xterm/
cp "$tmp"/xterm-addon-fit-*/package/lib/addon-fit.js vendor/xterm/
