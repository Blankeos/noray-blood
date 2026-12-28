# noray-blood
BIN = build/noray

.PHONY: build test conformance robustness stress fuzz soak docker bench clean

build: ## build/noray for this machine
	mkdir -p build
	blood build noray.main --release -o $(BIN)

test: ## unit tests, with the ones ported from the original
	blood check
	blood test

conformance: build ## black-box suite against the built server
	./conformance.sh $(BIN)

robustness: build ## the same suite with the inputs that crash the original
	NORAY_ROBUSTNESS=1 ./conformance.sh $(BIN)

stress: build ## hostile and broken clients
	NORAY_BIN=$(CURDIR)/$(BIN) node --test --test-force-exit --test-reporter=spec stress/stress.test.mjs

fuzz: build ## odd lines, requests and datagrams for 10 seconds
	NORAY_BIN=$(CURDIR)/$(BIN) node stress/fuzz.mjs 10

soak: build ## a few minutes of short games, watching memory (Linux)
	NORAY_BIN=$(CURDIR)/$(BIN) node stress/soak.mjs 4

docker: ## build the image locally (never pushed)
	docker build --load -t noray-blood:local .

bench: ## Node, Go and Blood in local containers (see bench/run.sh)
	bench/run.sh all

clean:
	rm -r build
