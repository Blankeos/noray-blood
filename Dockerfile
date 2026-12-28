# syntax=docker/dockerfile:1
FROM debian:trixie-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates clang curl lld musl-dev
WORKDIR /src
COPY package.blood ./
RUN version=$(sed -n 's/^    toolchain: "\(.*\)"$/\1/p' package.blood) \
    && curl -fsSL --retry 3 -o /tmp/install.sh "https://raw.githubusercontent.com/anomalyco/blood/v$version/tools/install/install.sh" \
    && sh /tmp/install.sh --version "$version"
ENV PATH=/root/.blood/bin:$PATH
COPY src ./src
# Static, for any CPU of the architecture.
RUN mkdir /out && BLOOD_CPU=generic blood build noray.main --release --target "$(uname -m)-unknown-linux-musl" -o /out/noray

FROM scratch
COPY --from=build /out/noray /noray
# UDP host for remote address registration
EXPOSE 8809/udp
# TCP host for commands
EXPOSE 8890/tcp
# HTTP host for Prometheus metrics
EXPOSE 8891/tcp
USER 65534:65534
ENTRYPOINT ["/noray"]
