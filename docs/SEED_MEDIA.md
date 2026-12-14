# Offline seed media review

[New-SeedIso.ps1](../linux/tools/New-SeedIso.ps1) is a recovered first-party host utility. The original project file-add record contains the complete implementation. Its 1,206 bytes match both archived copies and independent historical caller pins. The earlier archive classified files by location, including this tool from outside the reviewed source directory. No development transcript or site material is included. The release manifest records its SHA-256. This file was absent from the frozen source export. No controller, agent, trust or runtime behavior was changed.

## Contract

Use Windows with PowerShell, the Windows IMAPI2FS.MsftFileSystemImage COM component and a permitted Add-Type C# compiler. The historical Linux installation script requires PowerShell 7.5. Use a clean process with no preloaded VirtualHypoIsoWriter type. If COM or compilation is unavailable or blocked by policy, stop. Never weaken application control.

Source is a directory, Destination is a new ISO file and Label defaults to CIDATA. The helper adds the source contents at the image root, uses [ISO 9660 and Joliet](https://learn.microsoft.com/en-us/windows/win32/api/imapi2fs/ne-imapi2fs-fsifilesystems), obtains an image stream and writes it with create-new semantics. It does not verify provenance, prepare a seed, sign an image or perform installation.

## Controlled fixture exercise

Only after operator approval, in an isolated offline Windows build directory, create a new disposable source containing two short, harmless, independently inventoried files named `user-data` and `meta-data`. Preflight the exact paths and hashes, no unexpected files, symlinks, reparse points, hard links or alternate streams. Keep the destination outside the source and require a new, protected path. In a clean process verify the approved script digest before using this invocation shape.

```powershell
& $verifiedSeedHelper -Source $fixtureDirectory -Destination $newFixtureIso -Label CIDATA
```

Inspect the ISO with an approved non-executing reader. Require the expected volume label, exact names at the root, file count, byte lengths and independently computed member hashes. Check case aliases and both filesystem views. Verify an existing destination is refused and its bytes remain unchanged. Do not use this fixture as installation evidence. These tests are specified, not executed for this source release.

## Actual installation media

A reviewed seed must be operator-approved and independently measured. Obtain Ubuntu NoCloud inputs from the approved provisioning process for that target. Historical images included private enrollment inputs. Keep any real seed and all resulting images in private custody. Never commit or upload them. Do not use a personal directory as input.

Long filenames have previously been truncated and COM handles can outlive a call. Stop on any name mismatch, incomplete write, open handle or readback error. Record the exact ISO hash and separately approved member inventory. Do not assume identical ISO hashes across builds. Before an authorized historical installation, stage the verified helper at a protected path that the reviewed caller accepts and recheck its pin. Never rewrite caller checks to point into a writable checkout.
