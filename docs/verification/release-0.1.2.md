# 0.1.2 release verification

Date: 2026-12-06

- Android package: versionName 0.1.2, versionCode 3; stable certificate retained, v2 signature verified. Lint: 0 errors, 2 existing warnings.
- Source release commit: `7cdfd0d57dffaa14889735b507d0b888c40b9def`.
- Windows portable x64 EXE: 111,908,856 bytes, SHA256 `edbef032acb36d5bb68db1fac8b163d83534982f8cdad367562eea056cb939ab`.
- The Windows runner verified packaged window loading, renderer isolation, HTTP relay, bundled APK, single instance and clean shutdown. Both binaries and checksums were published. A fresh public EXE download matched the build hash.
- Evidence: https://github.com/a0912431221-arch/lan-audio/actions/runs/47614688203 (attempt 2: Android, Windows and publish jobs succeeded).
- The subsequent Pages job from the version tag was blocked by the environment's main-branch-only deployment rule. Website refresh now runs from the default branch after successful releases, preserving that rule.

The first attempt also exposed a brittle global port-vacancy assertion. A service can correctly close its own listener while another process reuses that port. Main now checks the owned server and owned PCM connection directly. The original run's logs do not identify the responding process, so port reuse is a demonstrated failure mode rather than a proven attribution for that run.

The user confirmed a normal phone connection with 0.1.1, and the desktop showed an active sender receiving over 26 MB. Audible microphone/internal playback, latency and Android background stability remain separate device checks. The Windows EXE is unsigned; updates are manual downloads from versioned Releases.
