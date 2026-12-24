# Changelogs

Process notes, architecture decisions, and verification logs for `chaxus/stoa`.

| Date | Entry | Summary |
| --- | --- | --- |
| 2026-12-24 | [mcp-host-idle-eco-voice-keychain](2026-12-24-mcp-host-idle-eco-voice-keychain.md) | Add Streamable HTTP MCP Host, Idle Auto-Unload (auto-save KV + free RAM), Eco battery mode (`-b 512 -ub 256`), offline macOS TTS (`Speak`), and macOS Keychain storage for Cloud API keys |
| 2026-12-24 | [frontier-mtp-64k-specialists-and-deferred](2026-12-24-frontier-mtp-64k-specialists-and-deferred.md) | Add native `MTP` speculative mode (`draft-mtp`), `64K Q4` extreme context, `Ministral-3-14B` / `Devstral-24B` specialist catalog, and formally document deferred frontier items (TurboQuant 2–3 bit KV, ANE/NPU heterogeneous offload, native 1.58-bit BitNet) with exact adoption triggers |
| 2026-12-24 | [kv-slot-rag-autoroute-mlx](2026-12-24-kv-slot-rag-autoroute-mlx.md) | Add SSD KV slot persistence (`Save KV` / `Load KV`), zero-RAM local RAG + rolling history compaction, heuristic Auto-Router, and Apple MLX dual-engine support |
| 2026-12-24 | [cross-platform-5-targets](2026-12-24-cross-platform-5-targets.md) | Adapt Stoa across macOS, Windows, Linux, iOS, and Android (responsive mobile drawer + safe areas, Linux `/proc/meminfo` Fit Guard, cross-platform binary/cache discovery, unified `scripts/package.sh`, `package-windows.ps1`, and GitHub Actions matrix) |
| 2026-12-24 | [extreme-tuning-and-macos-bundle](2026-12-24-extreme-tuning-and-macos-bundle.md) | Complete remaining extreme local-LLM levers: asymmetric `32K Q8/Q4` KV cache, 32 GB+ Sparse MoE catalog + `--cpu-moe` offload, optional Draft+N-gram speculative decoding, one-click macOS `iogpu.wired_limit_mb` hint, and verified `Stoa.app` packaging |
| 2026-12-24 | [p3-harness-gbnf-and-tools](2026-12-24-p3-harness-gbnf-and-tools.md) | Ship P3 Lightweight Harness: GBNF `json_object` structured-output toggle, curated 4-tool local loop (`get_system_info`, safe `calculate`, `list_directory`, `read_text_file`), and automatic output compaction |
| 2026-12-24 | [p2-hybrid-routing-and-fit-guard](2026-12-24-p2-hybrid-routing-and-fit-guard.md) | Ship P2 hybrid Local/Cloud OpenAI-compatible routing and macOS Hardware Fit Guard (`sysctl -n hw.memsize` + dynamic 16K/32K swap-risk badges) |
| 2026-12-24 | [p1-multimodal-and-quick-ask](2026-12-24-p1-multimodal-and-quick-ask.md) | Ship P1 multimodal image picker & clipboard screenshot OCR (`image_url`), macOS menu bar `Tray`, and global `⌘⇧K` floating `QuickAskPanel` window |
| 2026-12-24 | [stoa-bootstrap-and-p0](2026-12-24-stoa-bootstrap-and-p0.md) | Bootstrap native macOS `stoa` client on `longbridge/nsh`, add managed `llama-server` process lifecycle + local model discovery + `package-macos.sh`, ship P0 UX (collapsible Thinking, code cards with Copy, Regenerate, persistence), and document P0–P3 roadmap |
