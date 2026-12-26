# Verified Local Runtime

## Highlights

- **Downloaded engines and voice tools are verified**: llama.cpp and whisper.cpp builds are pinned, and each archive must match its SHA-256 before it is unpacked. A CUDA install now brings its runtime libraries.
- **A downloaded `llama-server` can start.** NSH only runs listed paths, so it was always refused. On Windows, stopping the engine also stops the server behind its launcher.
- **Start fails when another program holds the port**, instead of chatting with the wrong server, and a long first download no longer times out.
- **Truncated Whisper models are not treated as installed**, and split GGUF models download and load all their parts.
- **Read aloud uses the system voice.** Online voices, which send the reply text to Microsoft, are now a setting that is off by default (macOS).

## Verification

- `src/local-runtime.test.ts` covers checksums, plans, port conflicts and download progress with fakes; the macOS arm64 archive was installed and `llama-server --version` run for real.
- Installs on Windows and Linux were not run.
