# Changelog

## 0.1.1 — SSH Result Preservation

- During command execution, exit code 255 with host key diagnostic text now returns the command result with `remoteEnd: "unknown"`. Output stays within the shared 64 KiB limit. The previous classification could discard the result and skip the idle shutdown pause.
- A host key failure during the readiness check still stops the request before the command is sent. SSH trust settings are unchanged.
- Integrations should check `exitCode` and `remoteEnd` even when the CLI exits with 0 or MCP returns a non-error result. Check the host identity, remote processes and expected files before deciding whether to retry.
- State errors now identify the failing phase and preserve available command results. A lost task lease pauses automatic shutdown on the managed boot. Invalid idle or keep-alive timestamps block automatic shutdown.
- Before upgrading, let existing clients and timers finish. Check nested error details and verify effects before retrying.
- The [English guide](README.md#command-results) and [中文指南](README.zh-CN.md#命令结果) show how to submit a Windows PowerShell block and check native exit codes.

## [0.1.0](https://github.com/Echo-aloha/VirtualHypo/releases/tag/v0.1.0) — 2026-12-26

Initial public release of this codebase with a PowerShell CLI and five MCP tools for managing Hyper-V guests, running commands, transferring files and managing checkpoints.
