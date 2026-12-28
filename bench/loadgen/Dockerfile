# Load generator image (build context: this folder).
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/loadgen .

FROM scratch
COPY --from=build /out/loadgen /loadgen
ENTRYPOINT ["/loadgen"]
