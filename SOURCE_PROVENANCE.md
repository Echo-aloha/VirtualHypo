# Source provenance

The first public source release, V3.0.1, retains application sources from the internal V3.0.0 baseline and selects cross-spawn 7.1.2 from the public npm registry. The V3.0.0 operational acceptance does not cover this dependency change. The original [seed utility](docs/SEED_MEDIA.md) was recovered separately from two historical archives. The scenario registries and operator guides are new distribution material. The public repository has an independent history. The private commit map, host inventory and evidence are maintained separately. This tree defines the three role selections and contains their actual source files.

The transformation preserves role boundaries, CLI/MCP entry points, controllers, channels, guest code, tests, historical maintenance logic, build inputs and the offline assembly tools. Template sites for environment-specific literals replace private paths, identities and historical identifiers. Original internal object IDs, runtime hashes and internal evidence references are excluded from the public metadata.

Use [VERSION_MANIFEST.json](VERSION_MANIFEST.json) for each role's registry, binding and assembler hashes. Every registry entry maps logical path to stored bytes, kind, SHA-256 and token sequence. The 54 groups in [common/shared.json](common/shared.json) refer to identical base bytes. Selected images remain role-specific. A public source hash cannot authorize a live installation.

## V3.0.2 public maintenance release

The reviewed private V3.0.2 candidate was built on a private snapshot with the same tree as public V3.0.1. This public commit takes V3.0.1 as its sole parent. It carries the reviewed source with final release wording, related metadata and a list of deferred findings. The nine scenario selections, runtime files, templates, tools, tests and five lockfiles match the reviewed candidate. No private Git history is part of the public commit.

The source correlation digest in VERSION_MANIFEST.json is SHA-256 of the internal release commit and tree IDs in lowercase hex separated by one ASCII space, with no final newline. The owner holds the corresponding IDs and the separate installation record. The digest conveys no deployment authority. No internal parent history is imported.

## V3.0.4 public source release

The sole parent is public V3.0.2. This release includes the V3.0.3 maintenance milestone and the V3.0.4 Linux Controller correction. There is no public V3.0.3 tag. See the [isolated regression instructions](verification/control/README.md) for the historical comparison input.

The two Linux Controller selections, test programs and five dependency locks match the reviewed source. The panel, Windows, Client, Guest and Adapter were carried forward from the earlier milestone. The version manifest records the accepted site's version. For this maintenance release its source correlation uses the accepted Linux correction commit and tree, with the digest convention above. The public Git history is independent.

The [owner guide](owner/README.md) describes the eight site-specific fields of the separate owner/site.json.in template. The source archive contains no populated control file, deployment approvals or site receipts.
