'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  detectFormat,
  estimateVram,
  isHardcodedSecret,
  parseLlmConfig,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildInventoryCsv,
} = require('../src/llmview');
const { LlmViewModel } = require('../src/view');
const { editorHtml, csp } = require('../src/html');

describe('Ollama & vLLM Model Viewer parser', () => {
  it('detects Modelfile, LiteLLM Config and vLLM Config formats', () => {
    assert.equal(detectFormat('FROM llama3.1:8b', 'Modelfile'), 'Ollama Modelfile');
    assert.equal(detectFormat('model_list:\n  - model_name: a', 'litellm_config.yaml'), 'LiteLLM Config');
    assert.equal(detectFormat('model: meta-llama/Llama-3.1-8B\nquantization: awq', 'vllm.yaml'), 'vLLM Config');
  });

  it('estimates quantization and VRAM for 8B Q4_K_M and 70B FP16 models', () => {
    const q4 = estimateVram('llama3.1:8b-instruct-q4_K_M', '', 16384);
    assert.equal(q4.paramsB, 8);
    assert.equal(q4.quant, 'Q4_K_M');
    assert.ok(q4.totalGb > 5 && q4.totalGb < 12);

    const fp16 = estimateVram('meta-llama/Llama-3.1-70B-Instruct', 'float16', 8192);
    assert.equal(fp16.paramsB, 70);
    assert.equal(fp16.quant, 'FP16');
    assert.ok(fp16.totalGb > 140);
  });

  it('parses sample Modelfile with zero errors and accurate model/param counts', () => {
    const buf = fs.readFileSync(path.join(__dirname, '..', 'samples', 'Modelfile'));
    const p = parseLlmConfig(buf, 'Modelfile');
    assert.equal(p.meta.format, 'Ollama Modelfile');
    assert.equal(p.stats.modelCount, 1);
    assert.ok(p.stats.paramCount >= 5);
    assert.equal(p.stats.findingErrors, 0);
  });

  it('flags hardcoded API keys, trust-remote-code, exposed 0.0.0.0, and high temperature', () => {
    const badVllm = [
      'model: Qwen/Qwen2.5-72B-Instruct',
      'dtype: float16',
      'host: 0.0.0.0',
      'trust-remote-code: true',
      'gpu-memory-utilization: 0.98',
    ].join('\n');
    const p1 = parseLlmConfig(badVllm, 'vllm.yaml');
    assert.ok(p1.findings.some((f) => f.rule === 'trust-remote-code'));
    assert.ok(p1.findings.some((f) => f.rule === 'exposed-bind-no-auth'));
    assert.ok(p1.findings.some((f) => f.rule === 'high-gpu-mem-util'));

    const badLite = [
      'model_list:',
      '  - model_name: prod',
      '    litellm_params:',
      '      model: openai/gpt-4o',
      '      api_key: sk-live1234567890abcdef',
      '      temperature: 1.9',
    ].join('\n');
    const p2 = parseLlmConfig(badLite, 'litellm_config.yaml');
    assert.ok(isHardcodedSecret('sk-live1234567890abcdef'));
    assert.equal(isHardcodedSecret('os.environ/OPENAI_API_KEY'), false);
    assert.ok(p2.findings.some((f) => f.rule === 'hardcoded-api-key'));
    assert.ok(p2.findings.some((f) => f.rule === 'high-temperature'));
  });

  it('builds view model, audit markdown, diff markdown, CSV and strict CSP HTML', () => {
    const a = parseLlmConfig(fs.readFileSync(path.join(__dirname, '..', 'samples', 'Modelfile')), 'Modelfile');
    const b = parseLlmConfig(fs.readFileSync(path.join(__dirname, '..', 'samples', 'vllm.yaml')), 'vllm.yaml');
    const vm = new LlmViewModel(a, 'Modelfile', 300);
    assert.ok(vm.count() > 0);
    vm.setFilter({ kind: 'model' });
    assert.equal(vm.count(), 1);
    assert.ok(buildAuditMarkdown([{ fileName: 'Modelfile', parsed: a }]).includes('Ollama & vLLM Config Security Audit'));
    assert.ok(buildDiffMarkdown('Modelfile', a, 'vllm.yaml', b).includes('Changed') || buildDiffMarkdown('Modelfile', a, 'vllm.yaml', b).includes('Added'));
    assert.ok(buildInventoryCsv(a).startsWith('line,name,scope,kind,value,security,errors,warnings'));
    assert.ok(csp('vscode-webview:', 'abc').includes("default-src 'none'"));
    assert.ok(editorHtml({ cspSource: 'vscode-webview:', script: 'a.js', styleUri: 'a.css', title: 'Modelfile', nonce: 'abc' }).includes('nonce-abc'));
  });
});
