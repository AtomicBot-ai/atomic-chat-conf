# atomic-chat-conf — remote configuration consumed by Atomic Chat at runtime.
#
# The mirror targets drive .github/workflows/mirror-upstream.yml, which takes a
# ggml-org/llama.cpp release tag, re-signs the Windows and macOS binaries with
# our certificates, publishes them as a release here and repoints
# backends/manifest.json at them.

REPO ?= AtomicBot-ai/atomic-chat-conf
RETAIN ?= 3
UPSTREAM_BASE = https://github.com/ggml-org/llama.cpp/releases/download

.PHONY: help mirror mirror-select mirror-local-macos verify-release validate \
	upstream-verify upstream-approve upstream-promote upstream-withdraw \
	prism-mirror prism-approve prism-withdraw

help:
	@echo "Targets:"
	@echo "  make mirror TAG=b10405        Mirror + sign an upstream release and list it as a candidate"
	@echo "                                (runs CI, waits for it). PUBLISH=1 also promotes it for every"
	@echo "                                core; MIN_CORE=0.16.0 lists it for cores from that version"
	@echo "  make mirror-select TAG=b10405 Show which assets that tag would mirror (no side effects)"
	@echo "  make mirror-local-macos TAG=b10405"
	@echo "                                Sign the macOS asset locally; needs a Developer ID in the keychain"
	@echo "  make verify-release TAG=b10405 Check the published release is signed as expected"
	@echo "  make upstream-verify TAG=b10405"
	@echo "                                Run core's engine-candidate check on the signed mirror of a tag"
	@echo "                                (5 OS, waits for it) and print its verdict"
	@echo "  make upstream-approve TAG=b10405 [MIN_CORE=0.16.0] [ONLY=name,name]"
	@echo "                                Approve a listed release after it was verified (FORCE=1 skips the check)"
	@echo "  make upstream-promote TAG=b10405"
	@echo "                                Approve it for every core and move backends/manifest.json to it"
	@echo "                                (FORCE=1 skips the check)"
	@echo "  make upstream-withdraw TAG=b10405 REASON=\"...\""
	@echo "                                Pull a listed release from offers"
	@echo "  make prism-mirror TAG=prism-b10787-73bfe6c [MIN_CORE=0.18.2] [SIGN=0]"
	@echo "                                Mirror + sign a PrismML release and list it as a candidate (runs"
	@echo "                                CI). SIGN=0 copies it as is (builds clients already hold)"
	@echo "  make prism-approve TAG=prism-b10787-73bfe6c [MIN_CORE=0.18.2]"
	@echo "                                Approve every asset of a listed PrismML release after core's"
	@echo "                                engine-candidate passed on it (FORCE=1 skips the check)"
	@echo "  make prism-withdraw TAG=prism-b10787-73bfe6c REASON=\"...\""
	@echo "                                Pull a listed PrismML release from offers"
	@echo "  make validate                 Validate every manifest against its schema"
	@echo ""
	@echo "Variables: RETAIN=$(RETAIN) (releases kept), REPO=$(REPO)"

# Signing has to happen on native runners: AzureSignTool and signtool (the
# Key Vault signing path) run only on Windows, codesign only on macOS. One local command cannot
# cover both platforms, so this is a thin wrapper around the workflow.
mirror:
	@test -n "$(TAG)" || { echo "Usage: make mirror TAG=b10405"; exit 1; }
	@echo "$(TAG)" | grep -Eq '^b[0-9]+$$' || { echo "TAG must look like b10405"; exit 1; }
	gh workflow run mirror-upstream.yml --repo $(REPO) \
		-f tag=$(TAG) -f retain=$(RETAIN) \
		-f publish_manifest=$(if $(PUBLISH),true,false) \
		-f min_core_version=$(MIN_CORE)
	@echo "Waiting for the run to be queued..."
	@sleep 6
	@RUN_ID=$$(gh run list --repo $(REPO) --workflow mirror-upstream.yml \
		--limit 1 --json databaseId --jq '.[0].databaseId'); \
	echo "Watching run $$RUN_ID"; \
	gh run watch "$$RUN_ID" --repo $(REPO) --exit-status

mirror-select:
	@test -n "$(TAG)" || { echo "Usage: make mirror-select TAG=b10405"; exit 1; }
	@node .github/scripts/mirror.mjs select --tag $(TAG) >/dev/null

# Emergency path and debugging aid: produces the same macOS artifact the
# workflow would, using whatever Developer ID is in the local keychain. The
# Windows assets cannot be done this way.
mirror-local-macos:
	@test -n "$(TAG)" || { echo "Usage: make mirror-local-macos TAG=b10405"; exit 1; }
	@test "$$(uname -s)" = "Darwin" || { echo "macOS only"; exit 1; }
	@set -eu; \
	ASSET="llama-$(TAG)-bin-macos-arm64.tar.gz"; \
	IDENTITY=$$(security find-identity -v -p codesigning | grep "Developer ID Application" | head -1 | sed 's/.*"\(.*\)".*/\1/'); \
	test -n "$$IDENTITY" || { echo "No Developer ID Application identity in the keychain"; exit 1; }; \
	echo "Signing identity: $$IDENTITY"; \
	WORK=$$(mktemp -d); \
	trap 'rm -rf "$$WORK"' EXIT; \
	echo "Downloading $$ASSET..."; \
	curl -fSL --retry 5 --retry-delay 3 -o "$$WORK/$$ASSET" "$(UPSTREAM_BASE)/$(TAG)/$$ASSET"; \
	mkdir -p "$$WORK/extract"; \
	tar -xzf "$$WORK/$$ASSET" -C "$$WORK/extract"; \
	ROOT=$$(cd "$$WORK/extract" && ls -1); \
	SIGNED=0; \
	for bin in $$(find "$$WORK/extract/$$ROOT" -type f); do \
		if file "$$bin" | grep -q "Mach-O"; then \
			codesign --force --options runtime --timestamp \
				--entitlements .github/entitlements.plist \
				--sign "$$IDENTITY" "$$bin"; \
			codesign --verify --strict "$$bin"; \
			SIGNED=$$((SIGNED + 1)); \
		fi; \
	done; \
	test "$$SIGNED" -gt 0 || { echo "No Mach-O binaries found"; exit 1; }; \
	echo "Signed $$SIGNED Mach-O binaries"; \
	tar -czf "$$PWD/$$ASSET" -C "$$WORK/extract" "$$ROOT"; \
	echo "Wrote $$PWD/$$ASSET"; \
	echo "Upload it with: gh release upload $(TAG) $$ASSET --clobber --repo $(REPO)"

verify-release:
	@test -n "$(TAG)" || { echo "Usage: make verify-release TAG=b10405"; exit 1; }
	@set -eu; \
	WORK=$$(mktemp -d); \
	trap 'rm -rf "$$WORK"' EXIT; \
	gh release download $(TAG) --repo $(REPO) --dir "$$WORK" \
		--pattern 'llama-$(TAG)-bin-macos-arm64.tar.gz'; \
	tar -xzf "$$WORK/llama-$(TAG)-bin-macos-arm64.tar.gz" -C "$$WORK"; \
	ROOT=$$(cd "$$WORK" && ls -1d llama-$(TAG)); \
	echo "=== macOS signature:"; \
	codesign -dv --verbose=2 "$$WORK/$$ROOT/llama-server" 2>&1 | grep -E "Authority|TeamIdentifier|flags"; \
	codesign --verify --strict "$$WORK/$$ROOT/llama-server"; \
	echo "macOS asset OK. Windows assets need 'signtool verify /pa' on a Windows host."

# Core's engine-candidate workflow checks the signed archives this repository
# mirrors for a tag (repo=AtomicBot-ai/atomic-chat-conf, candidate_id
# conf-<tag>): core's suites and live llama.cpp tests on five OSes.
upstream-verify:
	@test -n "$(TAG)" || { echo "Usage: make upstream-verify TAG=b10405"; exit 1; }
	node .github/scripts/upstream-verify.mjs verify --tag $(TAG)

# The upstream release list is edited locally and lands through a pull
# request; the mirror workflow only ever adds candidates (or promotes with
# PUBLISH=1). Approving needs no re-mirror: the bytes verified are the bytes
# listed. Both refuse a tag no successful engine-candidate run names, unless
# FORCE=1.
UPSTREAM_GATE = node .github/scripts/upstream-verify.mjs gate --tag $(TAG) $(if $(FORCE),--force,)

upstream-approve:
	@test -n "$(TAG)" || { echo "Usage: make upstream-approve TAG=b10405 [MIN_CORE=0.16.0] [ONLY=name,name] [FORCE=1]"; exit 1; }
	@$(UPSTREAM_GATE)
	node .github/scripts/upstream-releases.mjs approve --tag $(TAG) \
		$(if $(MIN_CORE),--min-core-version $(MIN_CORE),) $(if $(ONLY),--only $(ONLY),)

upstream-promote:
	@test -n "$(TAG)" || { echo "Usage: make upstream-promote TAG=b10405 [FORCE=1]"; exit 1; }
	@$(UPSTREAM_GATE)
	node .github/scripts/upstream-releases.mjs promote --tag $(TAG)

upstream-withdraw:
	@test -n "$(TAG)" -a -n "$(REASON)" || { echo "Usage: make upstream-withdraw TAG=b10405 REASON=\"...\""; exit 1; }
	node .github/scripts/upstream-releases.mjs withdraw --tag $(TAG) --reason "$(REASON)"

# PrismML builds are mirrored and signed in CI like upstream ones
# (mirror-prism.yml): signing needs native runners. The engine update pipeline
# runs the same workflow, then prism-approve.yml; the approve and withdraw
# targets edit the file locally for a pull request.
prism-mirror:
	@test -n "$(TAG)" || { echo "Usage: make prism-mirror TAG=prism-b10787-73bfe6c [MIN_CORE=0.18.2] [SIGN=0]"; exit 1; }
	@echo "$(TAG)" | grep -Eq '^prism-b[0-9]+-[0-9a-f]{7}$$' || { echo "TAG must look like prism-b10787-73bfe6c"; exit 1; }
	gh workflow run mirror-prism.yml --repo $(REPO) \
		-f tag=$(TAG) -f min_core_version=$(MIN_CORE) \
		-f sign=$(if $(filter 0,$(SIGN)),false,true)

prism-approve:
	@test -n "$(TAG)" || { echo "Usage: make prism-approve TAG=prism-b10787-73bfe6c [MIN_CORE=0.18.2] [FORCE=1]"; exit 1; }
	@node .github/scripts/prism-manifest.mjs gate --tag $(TAG) $(if $(FORCE),--force,)
	node .github/scripts/prism-manifest.mjs approve --tag $(TAG) $(if $(MIN_CORE),--min-core-version $(MIN_CORE),)

prism-withdraw:
	@test -n "$(TAG)" -a -n "$(REASON)" || { echo "Usage: make prism-withdraw TAG=prism-b10787-73bfe6c REASON=\"...\""; exit 1; }
	node .github/scripts/prism-manifest.mjs withdraw --tag $(TAG) --reason "$(REASON)"

# Engine descriptors (runtimes/<engine_id>.json) are not named here: the
# runtime-descriptor-*.test.mjs files discover every one of them, schema
# included, so a new engine's descriptor is checked without editing this list.
validate:
	node --test .github/scripts/splash-manifest.test.mjs
	node --test .github/scripts/splash-catalog.test.mjs
	node .github/scripts/splash-manifest-check.mjs
	npx --yes ajv-cli@5 validate -s backends/splash-schema.json -d backends/splash-manifest.json --strict=false
	node --test .github/scripts/strata-manifest.test.mjs
	node --test .github/scripts/strata-catalog.test.mjs
	node --experimental-strip-types --test .github/scripts/strata-catalog-compat.test.mjs
	node .github/scripts/strata-manifest-check.mjs
	python3 -m unittest discover -s .github/scripts/strata -p test_package.py
	python3 -m unittest discover -s .github/scripts/strata -p test_atomic_owner_patch.py
	python3 -m unittest discover -s .github/scripts/strata -p test_atomic_owner_runtime.py
	npx --yes ajv-cli@5 validate -s backends/atomic-engine-schema.json -d backends/atomic-engine-manifest.json --strict=false
	node --test .github/scripts/atomic-engine-manifest.test.mjs
	npx --yes ajv-cli@5 validate -s backends/strata-schema.json -d backends/strata-manifest.json --strict=false
	npx --yes ajv-cli@5 validate -s backends/strata-schema.json -d backends/strata-manifest.v2.json --strict=false
	npx --yes ajv-cli@5 validate -s backends/strata-candidate-schema.json -d backends/strata-manifest.candidate.json --strict=false
	node --test .github/scripts/fastflowlm-upstream.test.mjs
	node --test .github/scripts/fastflowlm-manifest.test.mjs
	node --experimental-strip-types --test .github/scripts/fastflowlm-models.test.mjs
	node --test .github/scripts/fastflowlm-candidates.test.mjs
	node --test .github/scripts/fastflowlm-production.test.mjs
	node .github/scripts/fastflowlm-manifest-check.mjs
	node --test .github/scripts/modelscope.test.mjs .github/scripts/model-catalog.test.mjs .github/scripts/sync-recommendation-quants.test.mjs
	node .github/scripts/export-model-catalog.mjs --check
	npx --yes ajv-cli@5 validate -s models/schema.catalog.json -d models/catalog.json --strict=false
	node --test .github/scripts/recommendation-tiers.test.mjs
	node --test .github/scripts/runtime-descriptor.test.mjs
	node --test .github/scripts/environment-manifest.test.mjs
	node --test .github/scripts/environment-manifest-windows.test.mjs
	node --test .github/scripts/environment-manifest-windows-arm64.test.mjs
	node --test .github/scripts/inventory-digest.test.mjs
	node --test .github/scripts/runtime-descriptor-integrity.test.mjs
	node --test .github/scripts/environment-manifest-integrity.test.mjs
	node --test .github/scripts/runtime-descriptor-immutability.test.mjs
	node --test .github/scripts/environment-manifest-immutability.test.mjs
	npx --yes ajv-cli@5 validate -s providers/schema.json -d providers/registry.json --strict=false
	npx --yes ajv-cli@5 validate -s providers/schema.media.json -d providers/media.json --strict=false
	node .github/scripts/media-catalog-check.mjs
	npx --yes ajv-cli@5 validate -s models/schema.json -d models/recommended.json --strict=false
	npx --yes ajv-cli@5 validate -s models/schema.staff-picks.json -d models/staff-picks.json --strict=false
	npx --yes ajv-cli@5 validate -s models/schema.mobile.json -d models/mobile.json -d models/mobile-dev.json --strict=false
	npx --yes ajv-cli@5 validate -s models/mirrors/schema.json -d models/mirrors/mobile.json --strict=false
	npx --yes ajv-cli@5 validate -s models/schema.mobile-v2.json -d 'models/mobile-v2*.json' --strict=false
	node .github/scripts/mobile-catalog-v2-check.mjs
	node .github/scripts/mobile-catalog-check.mjs
	node --test .github/scripts/mobile-catalog.test.mjs
	npx --yes ajv-cli@5 validate -s models/schema.diffusion.json -d models/diffusion.json --strict=false
	npx --yes ajv-cli@5 validate -s models/schema.audio.json -d models/audio.json --strict=false
	node .github/scripts/audio-catalog-check.mjs
	node --test .github/scripts/audio-catalog-check.test.mjs
	npx --yes ajv-cli@5 validate -s models/schema.decision.json -d models/decision.json --strict=false
	node .github/scripts/decision-catalog-check.mjs
	npx --yes ajv-cli@5 validate -s models/schema.embedding.json -d models/embedding.json --strict=false
	node .github/scripts/embedding-catalog-check.mjs
	npx --yes ajv-cli@5 validate -s backends/schema.json -d backends/manifest.json --strict=false
	node --test .github/scripts/upstream-releases.test.mjs
	node --test .github/scripts/upstream-verify.test.mjs
	node --test .github/scripts/mirror.test.mjs
	npx --yes ajv-cli@5 validate -s backends/llamacpp-upstream-releases-schema.json -d backends/llamacpp-upstream-releases.json --strict=false
	node .github/scripts/upstream-releases.mjs check
	npx --yes ajv-cli@5 validate -s backends/turboquant-schema.json -d backends/turboquant-manifest.json --strict=false
	node --test .github/scripts/prism-manifest.test.mjs
	npx --yes ajv-cli@5 validate -s backends/atomic-prism-schema.json -d backends/atomic-prism-manifest.json --strict=false
	npx --yes ajv-cli@5 validate -s models/schema.atomic-prism-models.json -d models/atomic-prism-models.json --strict=false
	node .github/scripts/prism-manifest.mjs check
	npx --yes ajv-cli@5 validate -s backends/sdcpp-schema.json -d backends/sdcpp-manifest.json --strict=false
	@if [ -f backends/sdcpp-manifest.staging.json ]; then \
		npx --yes ajv-cli@5 validate -s backends/sdcpp-schema.json -d backends/sdcpp-manifest.staging.json --strict=false; fi
	node .github/scripts/sdcpp-manifest-check.mjs
	node --test .github/scripts/sdcpp-approve.test.mjs
	@if [ -f backends/audiocpp-manifest.json ]; then \
		npx --yes ajv-cli@5 validate -s backends/audiocpp-schema.json -d backends/audiocpp-manifest.json --strict=false; fi
	npx --yes ajv-cli@5 validate -s backends/audiocpp-schema.json -d backends/audiocpp-manifest.staging.json --strict=false
	node .github/scripts/audiocpp-manifest-check.mjs
	node --test .github/scripts/audiocpp-manifest-check.test.mjs
	node --test .github/scripts/audiocpp-approve.test.mjs
	npx --yes ajv-cli@5 validate -s backends/mlx-schema.json -d backends/mlx-manifest.json --strict=false
	npx --yes ajv-cli@5 validate -s backends/mlx-schema.json -d backends/mlx-manifest.staging.json --strict=false
	npx --yes ajv-cli@5 validate -r backends/mlx-schema.json -s backends/mlx-releases-schema.json -d backends/mlx-releases.json --strict=false
	node --test .github/scripts/mlx-manifest.test.mjs
	node --test .github/scripts/mlx-approve.test.mjs
	npx --yes ajv-cli@5 validate -s backends/foundry-local-schema.json -d 'backends/foundry-local-manifest*.json' --strict=false
	node .github/scripts/foundry-local-manifest-check.mjs backends/foundry-local-manifest.json backends/foundry-local-manifest.candidate.json
	npx --yes ajv-cli@5 validate -s models/schema.foundry-local-models.json -d models/foundry-local-models.json --strict=false
	node .github/scripts/foundry-local-models-check.mjs
	npx --yes ajv-cli@5 validate -s backends/litert-lm-schema.json -d backends/litert-lm-manifest.json --strict=false
	node --test .github/scripts/litert-lm-manifest-check.test.mjs
	node .github/scripts/litert-lm-manifest-check.mjs
	npx --yes ajv-cli@5 validate -s models/schema.litert-lm-models.json -d models/litert-lm-models.json --strict=false
	node --test .github/scripts/litert-lm-models-check.test.mjs
	node .github/scripts/litert-lm-models-check.mjs
	npx --yes ajv-cli@5 validate -s backends/geniex-schema.json -d backends/geniex-manifest.json --strict=false
	node --test .github/scripts/geniex-manifest-check.test.mjs
	node .github/scripts/geniex-manifest-check.mjs
	npx --yes ajv-cli@5 validate -s models/schema.geniex-models.json -d models/geniex-models.json --strict=false
	node --test .github/scripts/geniex-models-check.test.mjs
	node .github/scripts/geniex-models-check.mjs
	npx --yes ajv-cli@5 validate -s runtimes/environments/linux.schema.json -d runtimes/environments/linux.json --strict=true
	npx --yes ajv-cli@5 validate -s runtimes/environments/windows.schema.json -d runtimes/environments/windows.json --strict=true
	npx --yes ajv-cli@5 validate -s runtimes/environments/windows-arm64.schema.json -d runtimes/environments/windows-arm64.json --strict=true
	npx --yes ajv-cli@5 validate -s app/schema.json -d app/latest.json --strict=false
