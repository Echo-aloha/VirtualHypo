# Panel build and verification inputs

This source snapshot omits generated HTML, plugin bundles, npm installations, screenshots and deployment records. Use an approved disposable offline build environment. The private builder version identifies the locked tool package. VERSION identifies the product.

1. From the repository root, supply the verified dependencies for tools/build-panel/package-lock.json. Use Node 24. Keep the role runtime locks separate.
2. Create an empty ui directory in each of client/base, client/image, linux/base, linux/image/Controller, windows/base and windows/image. Run node tools/build-panel/build.mjs in that disposable copy. The generated ui/panel.html is required in each role. Stage it beside the corresponding assembled files and include it in the separately authorized inventory. Never base an installation solely on the source registry.
3. The builder also produces a DeepSeek Cordis bundle and an OpenCode GUI plugin in tools/build-panel/dist. Use the original MCP resources for Antigravity and Codex. No additional business server is required.
4. The roles.mjs, check.mjs and unified.mjs fixtures use synthetic inputs. render.mjs takes a browser executable and a separate output directory. Browser simulation does not establish desktop acceptance. The historical PowerShell argument fixture alone does not cover the full wrapper attributes.

Bind the fixed installation targets only on an approved Windows layout. Do not copy site configuration or secrets into a test. See [acceptance scope](../../docs/maintenance/V305-SUMMARY.md).
