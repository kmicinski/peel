#!/bin/sh
# Builds the Racket that Peel's browser edition runs (web/programs/racket/):
# Racket CS compiled to WebAssembly, with rackunit and raco test.
#
#   tools/racket-wasm.sh WORK
#
# WORK is a directory to build in, kept between runs: about 6 GB and an
# hour the first time. It needs git, make, a C compiler, python3 and curl,
# and nothing else installed: the Emscripten SDK and a Racket of the right
# version are fetched and built inside WORK.
#
# Racket does not build for WebAssembly as it comes. The racket-wasm
# project (github.com/bradlord/racket-wasm-backend, MIT/Apache) is a set of
# patches over Racket's source at one pinned commit, and a build that
# applies them; this script follows its CI recipe, pinned below.
set -eu

RACKET_WASM=411393882a1e9d726edc5dbc230b24f96d335398
EMSDK=5.0.7
GNU_BASH=5.2.37
GNU_BASH_SHA256=9599b22ecd1d5787ad7d3b7bf0c59f312b3396d1e281175dd1f8a4014da621ff

[ $# -eq 1 ] || { sed -n '2,15p' "$0"; exit 2; }
mkdir -p "$1"
work=$(cd "$1" && pwd)
here=$(cd "$(dirname "$0")/.." && pwd)
jobs=$( (command -v nproc >/dev/null && nproc) || sysctl -n hw.ncpu)
step() { printf '\n=== %s %s\n' "$(date +%H:%M:%S)" "$*"; }

# racket-wasm's scripts are written for bash 4 or later, and macOS ships 3.2:
# there, GNU bash is built here in WORK and put first for this build only.
if ! bash -c '[ "${BASH_VERSINFO[0]}" -ge 4 ]'; then
  if [ ! -x "$work/bash/bin/bash" ]; then
    step "bash $GNU_BASH (this system's is older than 4)"
    curl -fsSL "https://ftp.gnu.org/gnu/bash/bash-$GNU_BASH.tar.gz" -o "$work/bash.tar.gz"
    echo "$GNU_BASH_SHA256  $work/bash.tar.gz" | shasum -a 256 -c -
    rm -rf "$work/bash-src" && mkdir "$work/bash-src" && tar -xzf "$work/bash.tar.gz" -C "$work/bash-src" --strip-components=1
    (cd "$work/bash-src" && ./configure --prefix="$work/bash" && make -j"$jobs" && make install) > "$work/bash.log" 2>&1
  fi
  PATH=$work/bash/bin:$PATH
fi

step "racket-wasm at $RACKET_WASM"
rw=$work/racket-wasm
if [ ! -d "$rw/.git" ]; then
  # its history holds a prebuilt copy, hundreds of megabytes: not fetched
  git clone -q --filter=blob:none --sparse https://github.com/bradlord/racket-wasm-backend.git "$rw"
  git -C "$rw" sparse-checkout set --no-cone '/*' '!/apps/repl-main-dist'
fi
git -C "$rw" checkout -q "$RACKET_WASM"
sha=$(grep -oE '[0-9a-f]{40}' "$rw/upstream.lock" | head -1)

# What Peel ships: the core distribution, rackunit, and raco test.
mkdir -p "$rw/apps/peel/public"
cat > "$rw/apps/peel/app.rkt" <<'EOF'
#lang racket/base
(provide app)
(define app
  (hash 'pkgs      '(rackunit-lib compiler-lib)
        'wasm-libs '()
        'public    "public"
        'target    'browser))
EOF

step "a Racket of the same version, to cross-compile with (racket/racket at $sha)"
host=$work/host
chez=$host/racket/src/ChezScheme
if [ ! -x "$host/racket/bin/racket" ]; then
  rm -rf "$host"
  git init -q "$host"
  git -C "$host" fetch -q --depth 1 https://github.com/racket/racket.git "$sha"
  git -C "$host" checkout -q FETCH_HEAD
  # Chez Scheme starts from portable boot files, kept in racket/pb by version
  hex=$(grep -oE 'scheme-version #x[0-9a-fA-F]+' "$chez/s/cmacros.ss" | grep -oE '[0-9a-fA-F]{8}$')
  a=$(printf '%d' "0x$(echo "$hex" | cut -c1-2)"); b=$(printf '%d' "0x$(echo "$hex" | cut -c3-4)")
  c=$(printf '%d' "0x$(echo "$hex" | cut -c5-6)"); d=$(printf '%d' "0x$(echo "$hex" | cut -c7-8)")
  if [ "$d" -ne 0 ]; then base="v$a.$b.$c-pre-release.$d"; else base="v$a.$b.$c"; fi
  branch=$(git ls-remote --heads https://github.com/racket/pb.git | sed 's#.*refs/heads/##' | grep -E "^$base-[0-9]+$" | sort -V | tail -1)
  [ -n "$branch" ] || { echo "no racket/pb branch for Chez Scheme $base"; exit 1; }
  git clone -q --depth 1 --branch "$branch" https://github.com/racket/pb.git "$chez/boot/pb"
  rm -rf "$chez/boot/pb/.git"
  (cd "$host/racket/src" && ./configure && make -j"$jobs" && make install) > "$work/host.log" 2>&1
fi
scheme=$(find "$chez" -type f -path '*/bin/t*/scheme' | grep -v /xc- | head -1 || true)
if [ -z "$scheme" ]; then
  step "a threaded Chez Scheme, the cross-compiler's host"
  (cd "$chez" && ./configure --threads --disable-x11 && make -j"$jobs") > "$work/chez.log" 2>&1
  scheme=$(find "$chez" -type f -path '*/bin/t*/scheme' | grep -v /xc- | head -1)
fi
racket=$host/racket/bin/racket
"$racket" --version

step "Emscripten $EMSDK"
[ -d "$work/emsdk" ] || git clone -q https://github.com/emscripten-core/emsdk.git "$work/emsdk"
(cd "$work/emsdk" && ./emsdk install "$EMSDK" && ./emsdk activate "$EMSDK") > "$work/emsdk.log" 2>&1
set +u
EMSDK_QUIET=1 . "$work/emsdk/emsdk_env.sh"
set -u
emcc --version | head -1

# Packages are fetched by name from Racket's catalog, which gives today's
# source. Those kept in Racket's own repository (compiler-lib, which has
# raco test) must be the pinned commit's instead, or they use what this
# Racket does not have yet. So a catalog of that checkout's packages goes
# ahead of the network's, by the one line of racket-wasm that lists them.
"$racket" -l- pkg/dirs-catalog --quiet "$work/pinned-catalog" "$host/pkgs"
consume=$rw/build/consume.rkt
git -C "$rw" checkout -q "$RACKET_WASM" -- build/consume.rkt
sed "s|'catalogs   catalogs)|'catalogs   (apply append (map (lambda (c) (if c (list c) (list \"file://$work/pinned-catalog\" #f))) catalogs)))|" "$consume" > "$consume.new"
mv "$consume.new" "$consume"
grep -q pinned-catalog "$consume" || { echo "racket-wasm's build/consume.rkt has changed: the pinned catalog was not put in"; exit 1; }

step "Racket for WebAssembly"
cd "$rw"
"$racket" build/main.rkt sync
"$racket" build/main.rkt apply
"$racket" build/main.rkt app apps/peel --scheme "$scheme" --racket "$racket"

step "built: $rw/apps/peel/dist"
ls -l "$rw/apps/peel/dist"
