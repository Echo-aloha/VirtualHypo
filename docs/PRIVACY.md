# Distribution privacy review

The source release contains role source, maintenance templates, offline tooling, tests, dependency metadata, source registries and documentation. Internal history, deployment fingerprints, raw approvals, machine inventory, incident receipts and private mapping tables are excluded. Public history is generated independently under a project identity.

The review covers paths, plain text, encoded credential patterns, identity and locator formats, known private markers, links, binary files, repository metadata and the final ZIP inventory. Checks distinguish platform constants, well-known security principals, protocol identifiers, synthetic fixtures, loopback addresses and package integrity digests from live site data. A ten-byte test fixture is retained. No credential, live database, disk image, runtime package or deployment-specific approval is intentionally shipped.

A sanitized binding marks a required input, never a usable authorization. The assembly scripts can emit sensitive results once private inputs are supplied. Keep those results, logs and evidence outside any source repository. Do not upload a working directory or Git administrative files. Only a reviewed commit and separately verified release assets qualify for consideration.

Pattern checks and manual review cannot prove the absence of every possible disclosure. Repeat review after any file, license, history or archive change. See [deployment limitations](GAPS.md).
