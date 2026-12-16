# Peel on a server, for a class to watch and fork (README: "On a server").
# The host's terminals run inside this container, and nowhere else.
#
#   docker build -t peel .
#   docker run -d --name peel -p 127.0.0.1:7352:7352 -v peel-class:/class \
#     -e PEEL_PUBLIC=https://peel.example.edu -e PEEL_TOKEN=$(openssl rand -hex 16) peel
#
# Put a proxy that speaks HTTPS in front of 127.0.0.1:7352: it must pass
# the Host header on unchanged, and WebSocket upgrades under /api/.
FROM rust:1-bookworm AS build
WORKDIR /peel
COPY . .
RUN cargo build --release

FROM debian:bookworm-slim
# what Run and Test call: add a language's tools here to teach with it
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git python3 python3-pytest racket \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /peel/target/release/peel /usr/local/bin/peel
RUN useradd --create-home peel && mkdir /class && chown peel /class
USER peel
VOLUME /class
EXPOSE 7352
CMD ["sh", "-c", "exec peel /class --bind 0.0.0.0 --public \"$PEEL_PUBLIC\""]
