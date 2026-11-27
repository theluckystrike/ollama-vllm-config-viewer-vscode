# Ollama & vLLM Model Viewer for VS Code

Inspect `Modelfile`, `litellm_config.yaml` and `vllm.yaml` in VS Code without running Ollama, a vLLM server, or any network requests. Local model configs often hide a hardcoded API key or LiteLLM `master_key`, `trust-remote-code: true`, an unauthenticated `0.0.0.0` bind, an oversized context window that exhausts GPU memory, or an extreme sampling temperature. This extension parses local LLM configs statically in plain JavaScript with zero cloud calls.

![Ollama & vLLM Model Viewer showing base models, quantization and VRAM estimates, context and temperature parameters, and API-key and prompt hygiene findings](images/screenshot.png)

## What it opens

- `Modelfile`, `*.Modelfile` and `Modelfile.*` Ollama model definitions (`FROM`, `PARAMETER` `num_ctx`, `temperature`, `top_p`, `top_k`, `repeat_penalty`, `num_gpu`, `SYSTEM`, `TEMPLATE`, `ADAPTER`).
- `litellm_config.yaml` and `litellm_config.yml` proxy router configs (`model_list`, `litellm_params`, `api_base`, `api_key`, `rpm`, `tpm`, `router_settings`, `general_settings.master_key`).
- `vllm.yaml`, `vllm.yml`, `vllm_config.yaml` and `vllm_config.yml` serving configs (`model`, `quantization`, `dtype`, `tensor-parallel-size`, `max-model-len`, `gpu-memory-utilization`, `host`, `port`, `api-key`, `trust-remote-code`).
- Any matching file via the Command Palette or Explorer context menu (Open in Ollama & vLLM Model Viewer).
- Nothing to install, no Ollama or Python runtime invoked, no cloud or network calls.

## The free part

- Config summary bar: shows format (`Ollama Modelfile`, `LiteLLM Config`, or `vLLM Config`), line count, directive count, model count, estimated VRAM, security checks, and static findings.
- Models and VRAM view: lists every base model or LiteLLM route with parameter size, quantization level, estimated weights and KV cache VRAM, and serving target.
- Parameters and sampling view: highlights `num_ctx`, `max-model-len`, `temperature`, `top_p`, `top_k`, `repeat_penalty`, `gpu-memory-utilization`, and `tensor-parallel-size`.
- Prompt and key hygiene audit: flags hardcoded `api_key` or `master_key` values, `trust-remote-code: true`, `host: 0.0.0.0` without an API key, high temperature, and missing or short `SYSTEM` prompts.
- Filterable directive table: search and filter across models, parameters, security checks, and findings with a side detail panel.

## The Pro tools, with 1 free try

Pro adds the audit, diff and export steps: generate a Markdown VRAM, quantization, parameter and API-key hygiene audit for one local LLM config file or a folder, compare two Ollama, LiteLLM or vLLM configs in Markdown, or export Markdown and CSV model inventories locally. Your first try of each Pro tool is free. Zovo Pro is USD 19 once, and the team licence is USD 59.

## Why not plain text

Raw `Modelfile` and `litellm_config.yaml` files mix multi-line prompt templates, sampling flags, and proxy credentials in one flat file. Reading them in plain text makes it easy to miss a plaintext `sk-` key, a `trust-remote-code: true` flag, or a 70B FP16 model that will not fit on a single GPU. A local visual inspector puts models, VRAM math, parameters and security findings on one screen.

## More tools by Zovo

See full docs and install options at [vscode.zovo.one/extensions/zovo-ollama-vllm-config-viewer/](https://vscode.zovo.one/extensions/zovo-ollama-vllm-config-viewer/), browse all Zovo VS Code extensions at [vscode.zovo.one](https://vscode.zovo.one/), or explore [Zovo Pro](https://vscode.zovo.one/pro/).
