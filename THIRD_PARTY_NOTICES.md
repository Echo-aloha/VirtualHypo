# Third-party notices

This source distribution contains references to separately acquired software. No npm distribution, guest image, Windows component, compiler, SDK or external runtime is bundled. Package names and versions identify dependencies. They imply no endorsement. The project's Apache-2.0 license does not change the rights to any of these dependencies.

The table covers the runtime lock. The separate [panel lock](tools/build-panel/package-lock.json) records 114 MIT, seven ISC, two BSD-3-Clause and one BSD-2-Clause entries. See the [SBOM](sbom.cdx.json) for exact versions and hashes. No generated panel bundle is distributed here.

| Declared terms | Lock entries | Identification |
| --- | ---: | --- |
| [MIT](https://spdx.org/licenses/MIT.html) | 85 | Includes the two direct libraries, @modelcontextprotocol/sdk and zod. The complete inventory is in [the SBOM](sbom.cdx.json). |
| [ISC](https://spdx.org/licenses/ISC.html) | 7 | inherits, isexe, once, setprototypeof, which, wrappy, zod-to-json-schema |
| [BSD-2-Clause](https://spdx.org/licenses/BSD-2-Clause.html) | 1 | json-schema-typed |
| [BSD-3-Clause](https://spdx.org/licenses/BSD-3-Clause.html) | 2 | fast-uri, qs |

Retain the actual authors' copyright notices, license texts, conditions and disclaimers when applicable to your acquired copies. If redistributing any package, review the precise upstream archive and supply all required notices and licenses. Observe the BSD non-endorsement terms. This summary cannot replace those notices.

[Platform and toolchain providers](PREREQUISITES.md) supply software under separate terms. Windows IMAPI is a system dependency of the seed helper and is not included. Obtain licensed software directly through authorized channels. Never include local enrollment materials, credentials, deployment archives or third-party images in a public build.
