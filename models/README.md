# Model catalog ownership

`catalog.json` is the only editable desktop model catalog. Its `models` entries own sources and full HF commits; `collections` reference model and variant IDs.

The following files are **deprecated generated compatibility exports**, retained for released clients:

- `audio.json` — generated; do not edit independently.
- `recommended.json` — generated; do not edit independently.
- `staff-picks.json` — generated; do not edit independently.
- `diffusion.json` — generated; do not edit independently.
- `embedding.json` — generated; do not edit independently.
- `decision.json` — generated; do not edit independently.
- `litert-lm-models.json` — generated; do not edit independently.
- `geniex-models.json` — generated; do not edit independently.
- `foundry-local-models.json` — generated; do not edit independently.
- `atomic-prism-models.json` — generated; do not edit independently.

Their schemas carry `deprecated: true` as an editor annotation. The data files retain their original fields and `schema_version`: adding a deprecation field to those strict legacy payloads would break older readers.

Edit `catalog.json`, update selected HF metadata with `.github/scripts/refresh-model-catalog.mjs` when needed, then run `node .github/scripts/export-model-catalog.mjs` from the repository root. Run `make validate`; it checks semantic equality offline. Client bundled copies are generated with the same command's `--baseline` option.

## Simple setup card copy

Edit `collections.recommended.onboarding_cards` in `catalog.json` to change desktop onboarding text on the next catalog refresh. Each key is the lowercase repository ID with the edition suffix removed. For example, both Qwen4 editions use `atomicchat/qwen4-35b-a3b-gguf`. Spark uses the regular repository key. The Flash Next offer on Strata uses `strata:qwen38` for all quantizations.

Supply `en`, `fr` and `ru` objects with a short `label` (up to 30 characters) and a plain-text `description` (up to 140 characters). The desktop tries the exact locale, its base language and then English. Keep the text accurate for both editions. Include a card when adding a recommendation to any hardware tier. The compatibility exports omit this map.

## Recommendation sync

The **Sync recommendation quants** GitHub Actions workflow scans the GGUF chat repositories referenced by staff picks, recommendations and hardware tiers every four hours. It also accepts a manual run or a `model-published` repository dispatch to this repository. A successful update appends GGUF weights and projectors from one HF commit, preserves the curated default quants and engine file lists, and publishes the validated catalog to the default branch. If a pinned file changed or a shard set is incomplete, the job reports the affected repository and retains its previous revision. Other repositories can still update in that run. Staff picks using the Maya worker keep their manually qualified file lists, including DSpark and the projector. Update these cards with the [Atomic Engine manifest](../README.md#adding-compatible-weights-to-an-installed-build).

For Muse Glimmer 1.5, the sync checks the GGUF header of each new or changed weight at its pinned revision. Files with empty headers wait for a later sync. The Uncensored card excludes standard copies and LoRA adapters. Both cards exclude projectors until their categories include `vision`.

Deprecation ends independent authoring, not client support. Do not remove exports or stop generating them until a separate change explicitly ends support for every consumer. The core's Prism compatibility reader still consumes its generated export.

Mobile catalogs and versioned engine/runtime descriptors retain their own supported contracts.

## Public ModelScope mirrors

Run `node .github/scripts/modelscope.mjs` from the repository root for a read-only JSON report. Counts refer to file entries across plans. The report lists missing paths, unavailable listings, mismatches and plans without a pinned file list. Private, gated, Uncensored and abliterated sources are excluded.

The recommendation sync runs the audit with `--write` and uploads the report. Each eligible file in a model's `files` array can carry a `modelscope_revision` when the public mirror has the same repository, path, byte count and SHA-256. Other plans can check the same metadata at download time. The expected hash always comes from the original source.

Use `--write --hash-configs` to fill missing MLX draft file metadata and hash small configuration files from pinned HF commits. For an older release, use `node .github/scripts/export-model-catalog.mjs --mirror-baseline-from <release-catalog.json> --baseline <client-baseline.json>` to retain its model and quant selections. Add `--check` to verify the generated snapshot.

## FastFlowLM contract

`fastflowlm-models` is an optional collection in `catalog.json`, with
`header.schema_version: 1` and `entries: [{model, variant}]`. Its absence in an
older cache means an empty collection. There is no separate FLM compatibility
export. Existing export payloads and their URLs remain unchanged.

An entry has `kind: fastflowlm`, `format: fastflowlm` and one stable variant key
matching `definition.variant_id`. The definition contains `model_id`,
`variant_id`, `checkpoint` (native FLM tag), `minimum_flm_version` (Atomic build
ID, e.g. `flm-1.0.11-r1`), `local_only_protocol: 1`, `npu_generation: xdna2`,
context, license, gated status and explicit chat/tools/reasoning/structured-output
capabilities. A stock upstream version never proves local-only support.

Each source contains `{id, repo, revision}` pinned to a full commit. The optional
`host` is `huggingface` (default) or `github`. Resolve a Hugging Face file at
`https://huggingface.co/<repo>/resolve/<revision>/<source_path>` and a public GitHub
file at `https://raw.githubusercontent.com/<repo>/<revision>/<source_path>`.
Send HF credentials only to the allowed Hugging Face origin. GitHub files are anonymous. Each `files` entry has `source`, `source_path`,
local relative `path`, positive `size` and SHA-256. Small Git files need a hash
of their **contents**, not their Git blob SHA-1. The separate `components`
inventory names all weights, tokenizer, config, chat-template, kernels and
metadata paths; every reference must resolve to a file and every file must be
accounted for. A chat template embedded in tokenizer config references that
same file. Empty `kernels` is allowed only when the engine provides everything
needed; core qualification must prove that choice. Paths reject traversal,
Windows reserved names, case collisions and file/directory collisions.

Production definitions require `qualification.status: qualified` and HTTPS
live evidence. `candidate` entries are accepted only by explicit test/staging
validation and are never exported or offered in the production catalog.
Capabilities in a candidate are targets for validation, not certified claims.
The first qualified entry is `qwen3-0.6b-npu2`, using `flm-1.0.11-r2` with core
0.22.0 or newer. Its twelve-file plan retains the tested source commits and
hashes, including four kernels from the pinned FLM source tree. Only chat is
qualified; tools, reasoning and structured output remain false. The linked
acceptance report covers context 2048 on existing-driver Windows 11 and manual
Arch installations. Production limits the context to those tested 2048 tokens;
the staging candidate retains the upstream 32768-token target. It does not qualify automatic driver installation, service
accounts or the other staged models.

Use the [FastFlowLM consumer fixtures](../.github/fixtures/fastflowlm/README.md)
to develop against unreleased conf. They include real model pins, independent pinned
sources, small-file evidence and a pinned copy of the pre-FLM core parser.

The legacy `refresh-model-catalog.mjs` deliberately refuses FLM entries: repinning
one source without rebuilding its full file plan would keep stale hashes and
invalid qualification evidence. Stage and requalify a complete FLM definition
when any source changes.


### FastFlowLM upstream catalog

`fastflowlm-models` contains all 44 XDNA2 chat checkpoints in the shipped FLM source revision.
Ten entries have `definition.recommended: true`; all others remain available. Recommendations
are editorial and independent of hardware qualification. `qualification.status: upstream`
records upstream provenance; only `qualified` means Atomic's hardware acceptance passed.
Existing GGUF/MLX recommendation exports are unchanged.

Regenerate complete pinned file plans and matching core native profiles with:

```sh
python3 .github/scripts/import-fastflowlm.py /path/to/FastFlowLM ../atomic-chat-core
make validate
```

The importer reads the engine manifest's exact source commit, retains existing recommendations
and qualified entries, hashes small files and uses immutable Hub LFS hashes for weights.
It caches fetched data under `/tmp/atomic-flm-catalog-import-cache`; remove that disposable
cache before intentionally refreshing moving Hub branches. A failure aborts catalog writes.
Deploy the matching core before using the new upstream entries. No model weights are fetched
by this maintenance script. Standalone embeddings, decision/transcription models and models
for other NPU platforms are outside the current chat adapter.

## Strata contract

The optional `strata-models` collection references six `kind/format: strata`
entries. The additional `strata-cuda-models` collection references 29
`kind: strata-cuda`, `format: strata` profiles, including three NVFP4 packs.
Older Strata readers retain the original collection without interpreting new
profile shapes. These collections live only in `catalog.json`; no standalone
Strata model export is generated. The
released core 0.21.2 reader ignores this unknown kind/collection, and the new
conf reader returns an empty Strata collection when it is absent. A pinned
snapshot protects every existing export and the pre-Strata catalog records.

The initial recipes are Qwen3.8 IQ3_XXS with DFlash2, Qwen3.6 UD-Q4_K_XL with
embedded MTP, and DeepSeek V4.1 2.00 bpw with DSpark and six active experts.
Sources use immutable repository revisions. `source_path` locates the upstream
file; `path` is the safe relative installation path. Every file has an exact size,
SHA-256 and role. The plan includes shards, vision, draft/config/vocabulary,
expert profiles and DeepSeek Engram metadata as required. Tokenizer and chat
template come from the first pinned GGUF, rather than floating separate files.
Evidence comes from immutable Hub LFS metadata and hashes of small source files;
weights have not been downloaded or run by this change.

`engine_release`, `preparation_abi` and `preparation_recipe_id` must agree with
the core adapter and selected engine. Recipe ids select audited local core code,
never arbitrary commands from catalog data. `compatible_variants` is an allowlist:
Qwen3.6 excludes Metal/SYCL/Spark; DeepSeek excludes SYCL/CUDA12 and restricts AMD
to the specified device families. Availability of a binary does not qualify a GPU.

`requirements.download_bytes` is the exact sum of all source files. Disk accounting
also includes derivatives, temporary work and the previous installation. RAM and
VRAM are separate on discrete GPUs; unified memory is counted once. The pinned
`resource_estimator` recipe in core calculates actual RAM/VRAM/disk bounds using
the selected settings and hardware; `requires_core_check` prohibits treating
download size as an install or load eligibility check. No guessed memory minima
are provided. Qwen3.6 does not offer the SSD memory mode.

Capabilities describe the recipe's upstream support and prerequisites (including
the full JSON validator, verified draft/profile inputs and vision reader), not
successful Atomic acceptance. All 35 profiles are marked `upstream-supported`.
Promotion to `atomic-qualified` requires evidence for the exact bundle, model
and backend. Assign a real core version and qualify the runtime before offering
these candidate definitions as installable models.

### Add a model using an existing Strata profile

Copy the matching descriptor and use kind `strata-profile` in the optional
`strata-profile-models` collection. Give each quantization a unique
`variant_id` and set `definition.profile_id` to the original profile's
variant ID. Use the new ID in the variant map and collection reference.
Pin the weights and auxiliary files independently, record their file evidence,
and sum all file sizes in `requirements.download_bytes`. Keep the family's
preparation contract and use a subset of the original profile's supported hosts.

The three AtomicChat DeepSeek Uncensored entries show this format. Their weights
come from AtomicChat and their shared Engram comes from ISTA-DASLab. The Hub
groups their quantizations by the repository supplying the first weight shard.
Clients through core 0.24.4 ignore the optional collection. A new converter,
file layout, or hardware capability requires matching engine support.

## Splash contract

`collections.splash-models` is optional in schema version 1. Its absence means
there are no curated Splash profiles. The catalog generator includes it in
bundled snapshots. The existing compatibility exports keep their prior shape
and data.

Each profile describes one exact plan for the Splash version in the collection
header. It preserves the target's format and quant, names the runtime family
and assigns the files to target, DFlash2, optional vision, and optional loop
adapter roles. `recommended` identifies the suggested plan. The Qwen4 shared
PLE plans, for example, select different table bytes but use the same local
name for the last GGUF shard. Text-only use can omit the vision group. A file
present in both the target and vision groups is transferred once.

Sources are keyed separately so profiles can reuse hashes without copying the
underlying model or draft. Each Hugging Face source records its full revision,
access requirements, license metadata when available, and a per-file size and
SHA-256. Use the Hub's LFS SHA-256 for weights and hash the bytes of small Git
files at the pinned revision. For safetensors, include the index and its named
shards, matching configuration, and the tokenizer and template from the same
snapshot. Preserve the `tokenizer-compat/` directory where used by upstream.

An existing Model Hub card is addressed by `card.model` and an existing
variant by `card.variant`. If a pinned plan adds a variant to an existing card,
its own profile ID identifies that variant. A source without a previous card
uses the `hf:<lowercase repo>` ID and its title. Multiple quants and PLE plans
can share that card while retaining different profile IDs.

When adding a profile, confirm the family and matching draft config with the
[Splash release's model check](https://github.com/incoai/splash/blob/1.8.0/docs/models.md).
Check GGUF headers using bounded ranges and validate the index of a safetensors
checkpoint against the full file list. Record file roles and any projector,
PLE table, draft mask, or adapter separately. Splash 1.8.0 recognises the
27B Ternary Bonsai 2 and 2.5 PQ2_0 variants in the Qwen3.8-27B family. PTQ1_0
is incompatible. For compatible third-party variants outside the collection,
the runtime still needs to check the concrete local files before preparation.
Run the targeted checks from the repository root.

```sh
node --test .github/scripts/splash-catalog.test.mjs
node .github/scripts/export-model-catalog.mjs --check
```

## GGUF tensors read on demand

A chat GGUF shard may declare `lazy_tensor_bytes` alongside its size and SHA-256. Derive the byte count from the tensor dimensions and GGML block type in that pinned shard's GGUF header. Include only tensors the supported upstream llama.cpp reads on demand by default. Qwen4's `per_layer_token_embd.weight` is eligible in b12973 when it exceeds 4 GiB. Keep the full file size for downloads and disk checks. The refresh helper clears this measurement when the file hash changes.

## Desktop DSpark GGUF heads

Use an `auxiliary` entry with `definition.method = "dspark"`. The definition identifies the exact target checkpoint, a reference target file by SHA-256 and size, and the draft repository, pinned revision and quantization. The optional `target_repo` identifies the GGUF conversion repository for offline search. The file plan pins each draft by size and SHA-256, including mainline GGUF files published with a `.gguf_file` suffix. A draft can be installed independently of the target. The first two pairs were exercised against upstream b12722 on macOS arm64.
