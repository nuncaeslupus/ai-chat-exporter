# AI Chat Exporter — thin wrappers over pnpm scripts + extension dev loop.

ARSENAL_REPO    ?= https://github.com/nuncaeslupus/claude-arsenal.git
ARSENAL_REF     ?= v0.23.0
ARSENAL_PLUGINS ?= core
EXT_DIR         ?= dist/chrome
CDP_PORT        ?= 9333

# Single source of truth for the release version. The tag is DERIVED from
# package.json, never typed by hand, so `v<tag>` and the shipped manifest
# cannot drift apart. check-release.cjs already asserts package.json and
# manifest.base.json agree, so all three move together or the tag refuses.
VERSION         := $(shell node -p "require('./package.json').version")

.PHONY: help install dev build test lint typecheck validate package release-check tag tag-push clean chrome update-skills update-arsenal hero demo store-assets store-screenshots

help:
	@grep -E '^[a-z-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-15s\033[0m %s\n", $$1, $$2}'

install: ## Install dependencies
	pnpm install

dev: ## Rebuild Chrome bundle on every change
	pnpm dev:chrome

build: ## Production build (chrome + firefox)
	pnpm build

test: ## Run the test suite once
	pnpm test:run

lint: ## ESLint
	pnpm lint

typecheck: ## tsc --noEmit
	pnpm typecheck

validate: build ## lint + format + typecheck + tests + release-config checks (mirrors CI)
	pnpm lint
	pnpm format:check
	node build/check-release.cjs version
	node build/check-release.cjs node
	node build/check-release.cjs pipeline
	node build/check-release.cjs permissions
	pnpm typecheck
	pnpm test:coverage
	node build/check-release.cjs manifest

package: build ## Build and zip both stores + source
	pnpm package:all

release-check: validate package ## Everything a release needs to be green
	@ls -la dist/*.zip

tag: ## Create the annotated git tag for the version in package.json
	@test -z "$$(git status --porcelain)" || { echo "refusing to tag a dirty tree — commit or stash first"; exit 1; }
	@node build/check-release.cjs version
	@git rev-parse -q --verify refs/tags/v$(VERSION) >/dev/null \
	  && { echo "tag v$(VERSION) already exists — bump the version or delete the tag"; exit 1; } || true
	git tag -a v$(VERSION) -m "v$(VERSION)"
	@echo "created v$(VERSION) — push it with: make tag-push"

tag-push: ## Push the tag for the version in package.json
	@git rev-parse -q --verify refs/tags/v$(VERSION) >/dev/null \
	  || { echo "no tag v$(VERSION) — run 'make tag' first"; exit 1; }
	git push origin v$(VERSION)

chrome: ## Launch headless Chrome with the unpacked extension (CDP on $(CDP_PORT))
	@test -f $(EXT_DIR)/manifest.json || { echo "no build at $(EXT_DIR) — run 'make build'"; exit 1; }
	google-chrome --headless=new --remote-debugging-port=$(CDP_PORT) \
	  --user-data-dir=$$(mktemp -d) --no-first-run \
	  --disable-extensions-except=$(PWD)/$(EXT_DIR) --load-extension=$(PWD)/$(EXT_DIR) about:blank

hero: ## Redraw the README banner, docs/hero.svg and docs/hero.png (needs Chromium)
	uv run --with pillow python scripts/hero.py

REELSPEC ?= git+https://github.com/nuncaeslupus/reelspec@6a2257aeddeb95a1f45ad96f2de5f7752542c144

demo: ## Render the README promo video (demo/demo.gif + demo.mp4, reelspec) and the store art (needs uv, ffmpeg, openssl, poppler, libreoffice)
	uvx --from $(REELSPEC) reelspec render demo/board.yaml --format gif -o demo/demo
	uvx --from $(REELSPEC) reelspec render demo/board.yaml --preset youtube --format mp4 -o demo/demo
	pnpm install --frozen-lockfile
	rm -rf demo/build
	$(MAKE) store-assets

store-assets: ## Store screenshots (5 x 1280x800), small promo tile (440x280), marquee (1400x560) in demo/build/store/
	@test -f demo/build/en/chat-popup.png || { pnpm build:chrome && node demo/prep.mjs; }
	uvx --from $(REELSPEC) reelspec pictures demo/store.yaml --locale all -o demo/build/pictures
	mkdir -p demo/build/store
	cp demo/build/pictures/en/chrome/screenshot-*.png demo/build/store/
	cp demo/build/pictures/en/chrome/promo-small.png demo/build/store/promo-small-440x280.png
	cp demo/build/pictures/en/chrome/promo-marquee.png demo/build/store/promo-marquee-1400x560.png

store-screenshots: store-assets ## Copy the screenshots, in every language, to docs/store-listings/screenshots/
	node demo/store/publish.mjs

clean: ## Remove build output
	rm -rf dist build/.vite

update-arsenal: update-skills ## Re-vendor the arsenal AND refresh claude-arsenal/ from it
	@python3 .claude/skills/init/scripts/init.py --repo-path . --silent
	@echo "runtime bundle: $$(cat claude-arsenal/.bundle-version)"
	@bash tests/gate_run_test.sh >/dev/null && bash tests/release_gate_test.sh >/dev/null \
		&& echo "harness tests: ok" || echo "harness tests: FAILED — inspect before committing"

update-skills: ## Re-vendor claude-arsenal skills into .claude/skills
	@tmp=$$(mktemp -d); trap 'rm -rf $$tmp' EXIT; \
	git clone --depth 1 --branch $(ARSENAL_REF) $(ARSENAL_REPO) $$tmp >/dev/null 2>&1 && \
	bash $$tmp/scripts/vendor-skills.sh --src $$tmp --dest .claude/skills --plugins $(ARSENAL_PLUGINS)
