'use strict';
// Offline parser and static auditor for Modelfile, litellm_config.yaml and vllm.yaml.
// Pure JavaScript, zero network or child_process calls.

function detectFormat(text, fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.includes('modelfile') || /^\s*FROM\s+\S+/m.test(text)) return 'Ollama Modelfile';
  if (lower.includes('litellm') || /^\s*model_list\s*:/m.test(text) || /^\s*litellm_params\s*:/m.test(text)) return 'LiteLLM Config';
  if (lower.includes('vllm') || /^\s*(tensor-parallel-size|gpu-memory-utilization|max-model-len|served-model-name)\s*:/m.test(text)) return 'vLLM Config';
  if (/^\s*(model|quantization|dtype|host|port)\s*:/m.test(text)) return 'vLLM Config';
  return 'Ollama Modelfile';
}

function estimateVram(modelName, explicitQuant, ctxLen) {
  const s = `${modelName || ''} ${explicitQuant || ''}`.toLowerCase();
  let paramsB = null;
  const m = s.match(/(?:^|[^0-9.])(\d+(?:\.\d+)?)\s*b(?:[^a-z0-9]|$)/);
  if (m) paramsB = parseFloat(m[1]);
  else if (s.includes('mixtral') || s.includes('8x7b')) paramsB = 46.7;
  else if (s.includes('8x22b')) paramsB = 141;
  else if (s.includes('phi-3-mini') || s.includes('phi3:mini')) paramsB = 3.8;
  else if (s.includes('gemma2') || s.includes('llama3')) paramsB = 8;

  let quant = 'Q4_K_M';
  let bpp = 0.62;
  if (/fp16|f16|float16|bf16|bfloat16/.test(s)) { quant = s.includes('bf16') ? 'BF16' : 'FP16'; bpp = 2.0; }
  else if (/fp32|f32|float32/.test(s)) { quant = 'FP32'; bpp = 4.0; }
  else if (/fp8|f8/.test(s)) { quant = 'FP8'; bpp = 1.05; }
  else if (/q8_0|int8|q8/.test(s)) { quant = 'Q8_0'; bpp = 1.08; }
  else if (/q6_k|q6/.test(s)) { quant = 'Q6_K'; bpp = 0.82; }
  else if (/q5_k|q5_0|q5/.test(s)) { quant = 'Q5_K_M'; bpp = 0.72; }
  else if (/awq|gptq|int4|q4_0|q4_k|q4/.test(s)) {
    quant = s.includes('awq') ? 'AWQ-4bit' : (s.includes('gptq') ? 'GPTQ-4bit' : 'Q4_K_M');
    bpp = 0.62;
  } else if (/q3_k|q3/.test(s)) { quant = 'Q3_K_M'; bpp = 0.5; }
  else if (/q2_k|q2/.test(s)) { quant = 'Q2_K'; bpp = 0.38; }

  const ctx = Number(ctxLen) > 0 ? Number(ctxLen) : 8192;
  if (!paramsB) {
    return { paramsB: null, quant, weightsGb: null, kvGb: null, totalGb: null, label: `${quant} (size unknown)` };
  }
  const weightsGb = +(paramsB * bpp).toFixed(1);
  const kvGb = +((ctx / 8192) * Math.max(0.5, paramsB * 0.08)).toFixed(1);
  const totalGb = +(weightsGb + kvGb + 0.8).toFixed(1);
  return { paramsB, quant, weightsGb, kvGb, totalGb, label: `~${totalGb} GB (${paramsB}B ${quant})` };
}

function isHardcodedSecret(val) {
  const v = String(val || '').trim().replace(/^['"]|['"]$/g, '');
  if (!v) return false;
  if (/^(os\.environ\/|\$\{?[A-Z0-9_]+\}?|env:|<.*>|changeme|your[_-]?key|placeholder|none|null|false)$/i.test(v)) return false;
  if (/^(sk-[A-Za-z0-9_-]{12,}|sk-proj-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9]{12,}|hf_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}|xai-[A-Za-z0-9]{12,})/.test(v)) return true;
  if (v.length >= 16 && /[A-Za-z]/.test(v) && /[0-9]/.test(v) && !/\s/.test(v) && !/^https?:\/\//.test(v)) return true;
  return false;
}

function maskSecret(key, val) {
  const k = String(key || '').toLowerCase();
  if (/(api[_-]?key|master[_-]?key|token|secret|password)/.test(k)) {
    const v = String(val || '').trim().replace(/^['"]|['"]$/g, '');
    if (!v) return '(empty)';
    if (/^(os\.environ\/|\$\{?[A-Z0-9_]+\}?|env:)/i.test(v)) return v;
    return `${v.slice(0, 4)}*** (masked)`;
  }
  return String(val == null ? '' : val);
}

function stripQuotes(s) {
  const t = String(s || '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

function parseLlmConfig(bufOrStr, fileName = 'Modelfile') {
  const text = Buffer.isBuffer(bufOrStr) ? bufOrStr.toString('utf8') : String(bufOrStr || '');
  const lines = text.split(/\r?\n/);
  const format = detectFormat(text, fileName);

  const rows = [];
  const modelItems = [];
  const paramItems = [];
  const securityItems = [];
  const findings = [];

  function addFinding(severity, category, rule, line, target, message, rowRef) {
    const f = { severity, category, rule, line, target, message };
    findings.push(f);
    if (rowRef) {
      rowRef.findings.push(f);
      if (severity === 'error') rowRef.errorCount += 1;
      else rowRef.warningCount += 1;
      rowRef.risk = rowRef.errorCount > 0 ? 'error' : (rowRef.warningCount > 0 ? 'warning' : 'ok');
    }
  }

  function pushRow({ line, name, scope, kind, value, security = 'ok', badge = '', raw = '', attrs = {} }) {
    const r = {
      index: rows.length,
      line,
      name,
      scope,
      kind,
      value,
      security,
      badge: badge || kind,
      risk: 'ok',
      errorCount: 0,
      warningCount: 0,
      raw,
      findings: [],
      attrs,
    };
    rows.push(r);
    return r;
  }

  if (format === 'Ollama Modelfile') {
    let baseModel = null;
    let baseLine = 1;
    let numCtx = 8192;
    let systemPrompt = '';
    let systemLine = null;
    let hasSystem = false;

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const lineNum = i + 1;

      const m = trimmed.match(/^(FROM|PARAMETER|SYSTEM|TEMPLATE|ADAPTER|LICENSE|MESSAGE)\s+(.*)$/i);
      if (!m) continue;
      const directive = m[1].toUpperCase();
      let rest = m[2].trim();

      if (rest.startsWith('"""')) {
        let block = rest.slice(3);
        const endIdx = block.indexOf('"""');
        if (endIdx >= 0) {
          rest = block.slice(0, endIdx).trim();
        } else {
          const parts = [block];
          while (i + 1 < lines.length) {
            i += 1;
            const nl = lines[i];
            const e2 = nl.indexOf('"""');
            if (e2 >= 0) {
              parts.push(nl.slice(0, e2));
              break;
            }
            parts.push(nl);
          }
          rest = parts.join('\n').trim();
        }
      } else {
        rest = stripQuotes(rest);
      }

      if (directive === 'FROM') {
        baseModel = rest;
        baseLine = lineNum;
        const vram = estimateVram(rest, '', numCtx);
        const row = pushRow({
          line: lineNum,
          name: 'FROM',
          scope: 'Ollama',
          kind: 'model',
          value: rest,
          security: 'local',
          badge: vram.quant,
          raw: rawLine,
          attrs: { directive: 'FROM', baseModel: rest, quantization: vram.quant, vramEstimate: vram.label },
        });
        modelItems.push({
          line: lineNum,
          name: rest,
          provider: 'Ollama',
          quant: vram.quant,
          vram: vram.label,
          totalGb: vram.totalGb,
          status: vram.totalGb && vram.totalGb > 48 ? 'review' : 'ok',
          rowRef: row,
        });
      } else if (directive === 'PARAMETER') {
        const pm = rest.match(/^(\S+)\s+(.+)$/);
        const pKey = pm ? pm[1].toLowerCase() : rest.toLowerCase();
        const pVal = pm ? pm[2].trim() : '';
        const numVal = Number(pVal);
        if (pKey === 'num_ctx' && Number.isFinite(numVal)) numCtx = numVal;

        const row = pushRow({
          line: lineNum,
          name: `PARAMETER ${pKey}`,
          scope: 'Sampling',
          kind: 'param',
          value: pVal,
          security: 'ok',
          badge: 'param',
          raw: rawLine,
          attrs: { parameter: pKey, value: pVal },
        });
        let status = 'ok';
        if (pKey === 'temperature' && Number.isFinite(numVal) && numVal > 1.5) {
          status = 'review';
          addFinding('warning', 'Parameter', 'high-temperature', lineNum, 'temperature', `Temperature ${numVal} exceeds 1.5 and may cause unstable or repetitive output.`, row);
        }
        if (pKey === 'top_p' && Number.isFinite(numVal) && (numVal <= 0 || numVal > 1)) {
          status = 'review';
          addFinding('error', 'Parameter', 'invalid-top-p', lineNum, 'top_p', `top_p (${numVal}) should be in (0, 1].`, row);
        }
        if (pKey === 'num_ctx' && Number.isFinite(numVal) && numVal > 65536) {
          status = 'review';
          addFinding('warning', 'VRAM', 'large-context-window', lineNum, 'num_ctx', `num_ctx ${numVal} allocates a large KV cache; verify GPU VRAM headroom.`, row);
        }
        paramItems.push({ line: lineNum, name: pKey, category: 'Ollama Parameter', value: pVal, status });
      } else if (directive === 'SYSTEM') {
        hasSystem = true;
        systemPrompt = rest;
        systemLine = lineNum;
        const preview = rest.length > 100 ? `${rest.slice(0, 100)}...` : rest;
        const row = pushRow({
          line: lineNum,
          name: 'SYSTEM',
          scope: 'Prompt',
          kind: 'security',
          value: preview,
          security: 'review',
          badge: 'prompt',
          raw: rest,
          attrs: { directive: 'SYSTEM', length: rest.length, prompt: rest },
        });
        let posture = 'configured';
        let risk = 'ok';
        let detail = `System prompt configured (${rest.length} chars).`;
        if (rest.length < 20) {
          posture = 'short-prompt';
          risk = 'warning';
          detail = `System prompt is very short (${rest.length} chars); add explicit role and refusal boundaries.`;
          addFinding('warning', 'Prompt Hygiene', 'short-system-prompt', lineNum, 'SYSTEM', detail, row);
        }
        if (/(ignore previous instructions|disable safety|jailbreak)/i.test(rest)) {
          posture = 'unsafe-prompt';
          risk = 'error';
          detail = 'System prompt contains instruction-override or safety-disable phrasing.';
          addFinding('error', 'Prompt Hygiene', 'unsafe-system-prompt', lineNum, 'SYSTEM', detail, row);
        }
        if (isHardcodedSecret(rest) || /\bsk-[A-Za-z0-9_-]{12,}\b/.test(rest)) {
          posture = 'leaked-secret';
          risk = 'error';
          detail = 'Potential hardcoded API key detected inside SYSTEM prompt.';
          addFinding('error', 'Secret', 'secret-in-system-prompt', lineNum, 'SYSTEM', detail, row);
        }
        securityItems.push({ line: lineNum, key: 'SYSTEM', status: posture, risk, area: 'Prompt Hygiene', detail });
      } else {
        pushRow({
          line: lineNum,
          name: directive,
          scope: 'Ollama',
          kind: 'general',
          value: rest.length > 100 ? `${rest.slice(0, 100)}...` : rest,
          security: 'ok',
          badge: directive.toLowerCase(),
          raw: rawLine,
          attrs: { directive, value: rest },
        });
      }
    }

    // Recompute VRAM estimate with parsed num_ctx
    for (const mi of modelItems) {
      const vram = estimateVram(mi.name, '', numCtx);
      mi.vram = vram.label;
      mi.totalGb = vram.totalGb;
      if (mi.rowRef) {
        mi.rowRef.attrs.vramEstimate = vram.label;
        mi.rowRef.attrs.numCtx = numCtx;
      }
    }
    if (!baseModel) {
      addFinding('error', 'Model', 'missing-from', 1, 'FROM', 'Modelfile is missing a required FROM base model directive.');
    }
    if (!hasSystem) {
      securityItems.push({ line: baseLine, key: 'SYSTEM', status: 'missing', risk: 'warning', area: 'Prompt Hygiene', detail: 'No SYSTEM prompt defined in Modelfile.' });
      addFinding('warning', 'Prompt Hygiene', 'missing-system-prompt', baseLine, 'SYSTEM', 'No SYSTEM prompt defined; model defaults to base weights behavior.');
    }
    void systemPrompt; void systemLine;
  } else if (format === 'LiteLLM Config') {
    let section = 'root';
    let curModel = null;
    const models = [];

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const lineNum = i + 1;
      const indent = rawLine.length - rawLine.trimStart().length;

      if (indent === 0 && /^[a-zA-Z0-9_-]+\s*:/.test(trimmed)) {
        section = trimmed.split(':')[0].trim();
        continue;
      }

      if (section === 'model_list') {
        const listStart = trimmed.match(/^-\s+model_name\s*:\s*(.+)$/);
        if (listStart) {
          curModel = { line: lineNum, alias: stripQuotes(listStart[1]), model: '', apiBase: '', apiKey: '', maxTokens: '', temperature: '' };
          models.push(curModel);
          continue;
        }
        const kv = trimmed.match(/^([a-zA-Z0-9_.-]+)\s*:\s*(.*)$/);
        if (kv && curModel) {
          const k = kv[1];
          const v = stripQuotes(kv[2].replace(/\s+#.*$/, ''));
          if (k === 'model') curModel.model = v;
          else if (k === 'api_base') curModel.apiBase = v;
          else if (k === 'api_key') { curModel.apiKey = v; curModel.apiKeyLine = lineNum; }
          else if (k === 'max_tokens') { curModel.maxTokens = v; curModel.maxTokensLine = lineNum; }
          else if (k === 'temperature') { curModel.temperature = v; curModel.tempLine = lineNum; }
          else if (k === 'rpm' || k === 'tpm') {
            paramItems.push({ line: lineNum, name: `${curModel.alias}.${k}`, category: 'Rate Limit', value: v, status: 'ok' });
          }
          continue;
        }
      }

      const kv = trimmed.match(/^([a-zA-Z0-9_.-]+)\s*:\s*(.+)$/);
      if (kv) {
        const k = kv[1];
        const v = stripQuotes(kv[2].replace(/\s+#.*$/, ''));
        const isSec = /(master_key|api_key|salt_key|database_url|token|secret|host|cors)/i.test(k);
        const masked = maskSecret(k, v);
        const row = pushRow({
          line: lineNum,
          name: `${section}.${k}`,
          scope: section,
          kind: isSec ? 'security' : 'param',
          value: masked,
          security: isSec ? 'review' : 'ok',
          badge: isSec ? 'security' : section,
          raw: isSec ? `${k}: ${masked}` : rawLine,
          attrs: { section, key: k, value: masked },
        });
        if (isSec) {
          if (isHardcodedSecret(v)) {
            securityItems.push({ line: lineNum, key: `${section}.${k}`, status: 'hardcoded-secret', risk: 'error', area: 'API Key Hygiene', detail: 'Hardcoded secret value detected; use os.environ/ENV_VAR instead.' });
            addFinding('error', 'Secret', 'hardcoded-api-key', lineNum, `${section}.${k}`, `Hardcoded secret in ${section}.${k}; replace with os.environ/VAR_NAME.`, row);
          } else {
            securityItems.push({ line: lineNum, key: `${section}.${k}`, status: 'env-ref', risk: 'ok', area: 'API Key Hygiene', detail: `Referenced safely as ${masked}.` });
          }
        } else {
          paramItems.push({ line: lineNum, name: `${section}.${k}`, category: section, value: v, status: 'ok' });
        }
      }
    }

    for (const cm of models) {
      const target = cm.model || cm.alias;
      const vram = estimateVram(target, '', cm.maxTokens || 8192);
      const row = pushRow({
        line: cm.line,
        name: cm.alias,
        scope: 'LiteLLM',
        kind: 'model',
        value: `${target}${cm.apiBase ? ` @ ${cm.apiBase}` : ''}`,
        security: cm.apiKey ? (isHardcodedSecret(cm.apiKey) ? 'hardcoded-key' : 'env-key') : 'no-key',
        badge: vram.quant,
        raw: `model_name: ${cm.alias} -> ${target}`,
        attrs: { alias: cm.alias, model: target, apiBase: cm.apiBase || '(default)', vramEstimate: vram.label },
      });
      modelItems.push({
        line: cm.line,
        name: `${cm.alias} (${target})`,
        provider: cm.apiBase || 'LiteLLM Route',
        quant: vram.quant,
        vram: vram.label,
        totalGb: vram.totalGb,
        status: 'ok',
      });
      if (cm.apiKey) {
        const masked = maskSecret('api_key', cm.apiKey);
        if (isHardcodedSecret(cm.apiKey)) {
          securityItems.push({ line: cm.apiKeyLine || cm.line, key: `${cm.alias}.api_key`, status: 'hardcoded-secret', risk: 'error', area: 'API Key Hygiene', detail: `Hardcoded API key (${masked}) in LiteLLM model_list; use os.environ/KEY.` });
          addFinding('error', 'Secret', 'hardcoded-api-key', cm.apiKeyLine || cm.line, `${cm.alias}.api_key`, `Hardcoded API key in model "${cm.alias}"; use os.environ/ENV_VAR.`, row);
        } else {
          securityItems.push({ line: cm.apiKeyLine || cm.line, key: `${cm.alias}.api_key`, status: 'env-ref', risk: 'ok', area: 'API Key Hygiene', detail: `Uses ${masked}.` });
        }
      }
      if (cm.temperature && Number(cm.temperature) > 1.5) {
        addFinding('warning', 'Parameter', 'high-temperature', cm.tempLine || cm.line, `${cm.alias}.temperature`, `Temperature ${cm.temperature} exceeds 1.5.`, row);
      }
    }
  } else {
    // vLLM YAML config
    const kvMap = new Map();
    let modelName = '';
    let quantVal = '';
    let maxModelLen = 8192;
    let hostVal = '';
    let hostLine = 1;
    let hasApiKey = false;

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const lineNum = i + 1;
      const kv = trimmed.match(/^([a-zA-Z0-9_.-]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const k = kv[1];
      const v = stripQuotes(kv[2].replace(/\s+#.*$/, ''));
      const kl = k.toLowerCase();
      kvMap.set(kl, { line: lineNum, value: v });

      if (kl === 'model') modelName = v;
      if (kl === 'quantization' || kl === 'dtype') quantVal = `${quantVal} ${v}`.trim();
      if (kl === 'max-model-len' || kl === 'max_model_len') maxModelLen = Number(v) || maxModelLen;
      if (kl === 'host') { hostVal = v; hostLine = lineNum; }
      if (kl === 'api-key' || kl === 'api_key') hasApiKey = Boolean(v);

      const isModel = kl === 'model' || kl === 'served-model-name' || kl === 'tokenizer';
      const isSec = /^(api-key|api_key|host|port|trust-remote-code|trust_remote_code|ssl-keyfile|ssl-certfile|allowed-origins)$/.test(kl);
      const masked = maskSecret(k, v);
      const row = pushRow({
        line: lineNum,
        name: k,
        scope: 'vLLM',
        kind: isModel ? 'model' : (isSec ? 'security' : 'param'),
        value: masked,
        security: isSec ? 'review' : 'ok',
        badge: isModel ? 'model' : (isSec ? 'security' : 'param'),
        raw: isSec ? `${k}: ${masked}` : rawLine,
        attrs: { key: k, value: masked },
      });

      if (isSec) {
        if ((kl === 'api-key' || kl === 'api_key') && isHardcodedSecret(v)) {
          securityItems.push({ line: lineNum, key: k, status: 'hardcoded-secret', risk: 'error', area: 'API Key Hygiene', detail: 'Hardcoded vLLM api-key in config file; pass via environment or secret manager.' });
          addFinding('error', 'Secret', 'hardcoded-api-key', lineNum, k, 'Hardcoded vLLM api-key detected; avoid committing secrets in vllm.yaml.', row);
        } else if ((kl === 'trust-remote-code' || kl === 'trust_remote_code') && v.toLowerCase() === 'true') {
          securityItems.push({ line: lineNum, key: k, status: 'remote-code-exec', risk: 'error', area: 'Execution Safety', detail: 'trust-remote-code: true executes arbitrary Python from model repos.' });
          addFinding('error', 'Security', 'trust-remote-code', lineNum, k, 'trust-remote-code is enabled; pin model revision and verify repo code before serving.', row);
        } else {
          securityItems.push({ line: lineNum, key: k, status: 'configured', risk: 'ok', area: 'Serving Security', detail: `${k}: ${masked}` });
        }
      } else if (!isModel) {
        let status = 'ok';
        if ((kl === 'gpu-memory-utilization' || kl === 'gpu_memory_utilization') && Number(v) > 0.95) {
          status = 'review';
          addFinding('warning', 'VRAM', 'high-gpu-mem-util', lineNum, k, `gpu-memory-utilization (${v}) above 0.95 risks CUDA OOM under concurrency.`, row);
        }
        if ((kl === 'max-model-len' || kl === 'max_model_len') && Number(v) > 65536) {
          status = 'review';
          addFinding('warning', 'VRAM', 'large-context-window', lineNum, k, `max-model-len (${v}) requires substantial KV cache VRAM.`, row);
        }
        paramItems.push({ line: lineNum, name: k, category: 'vLLM Serving', value: v, status });
      }
    }

    if (hostVal === '0.0.0.0' && !hasApiKey) {
      securityItems.push({ line: hostLine, key: 'host', status: 'exposed-no-auth', risk: 'error', area: 'Network Exposure', detail: 'vLLM binds 0.0.0.0 without an api-key configured.' });
      addFinding('error', 'Security', 'exposed-bind-no-auth', hostLine, 'host', 'host is 0.0.0.0 without api-key; bind 127.0.0.1 or enforce authentication.');
    }

    if (modelName) {
      const vram = estimateVram(modelName, quantVal, maxModelLen);
      modelItems.push({
        line: (kvMap.get('model') || {}).line || 1,
        name: modelName,
        provider: 'vLLM Engine',
        quant: vram.quant,
        vram: vram.label,
        totalGb: vram.totalGb,
        status: vram.totalGb && vram.totalGb > 48 ? 'review' : 'ok',
      });
    }
  }

  const findingErrors = findings.filter((f) => f.severity === 'error').length;
  const findingWarnings = findings.filter((f) => f.severity === 'warning').length;
  const totalVramGb = modelItems.reduce((acc, m) => acc + (Number(m.totalGb) || 0), 0);

  return {
    meta: { format, fileName, totalVramGb: totalVramGb ? +totalVramGb.toFixed(1) : null },
    totalLines: lines.length,
    rows,
    modelItems: modelItems.map(({ rowRef, ...rest }) => rest),
    paramItems,
    securityItems,
    findings,
    stats: {
      rowCount: rows.length,
      modelCount: modelItems.length,
      paramCount: paramItems.length,
      securityCount: securityItems.length,
      findingErrors,
      findingWarnings,
    },
  };
}

function buildAuditMarkdown(entries) {
  const out = ['# Ollama & vLLM Config Security Audit', ''];
  for (const { fileName, parsed } of entries) {
    out.push(`## ${fileName} (${parsed.meta.format})`, '');
    out.push(`- Lines: ${parsed.totalLines}`);
    out.push(`- Directives: ${parsed.stats.rowCount}`);
    out.push(`- Models: ${parsed.stats.modelCount}${parsed.meta.totalVramGb ? ` (Est. VRAM: ~${parsed.meta.totalVramGb} GB)` : ''}`);
    out.push(`- Findings: ${parsed.stats.findingErrors} errors, ${parsed.stats.findingWarnings} warnings`, '');
    if (parsed.findings.length) {
      out.push('| Severity | Line | Rule | Target | Message |');
      out.push('| --- | ---: | --- | --- | --- |');
      for (const f of parsed.findings) {
        out.push(`| ${f.severity} | ${f.line} | \`${f.rule}\` | \`${f.target}\` | ${f.message.replace(/\|/g, '\\|')} |`);
      }
      out.push('');
    } else {
      out.push('No static security or VRAM findings detected.', '');
    }
  }
  return out.join('\n');
}

function buildDiffMarkdown(leftName, leftParsed, rightName, rightParsed) {
  const mapOf = (p) => new Map(p.rows.map((r) => [r.name, r.value]));
  const lMap = mapOf(leftParsed);
  const rMap = mapOf(rightParsed);
  const keys = Array.from(new Set([...lMap.keys(), ...rMap.keys()])).sort();
  const added = [];
  const removed = [];
  const changed = [];
  for (const k of keys) {
    if (!lMap.has(k)) added.push({ k, v: rMap.get(k) });
    else if (!rMap.has(k)) removed.push({ k, v: lMap.get(k) });
    else if (lMap.get(k) !== rMap.get(k)) changed.push({ k, a: lMap.get(k), b: rMap.get(k) });
  }
  const out = [
    `# Ollama & vLLM Config Diff: ${leftName} vs ${rightName}`,
    '',
    `- Baseline: \`${leftName}\` (${leftParsed.meta.format}, ${leftParsed.stats.findingErrors} errors, ${leftParsed.stats.findingWarnings} warnings)`,
    `- Target: \`${rightName}\` (${rightParsed.meta.format}, ${rightParsed.stats.findingErrors} errors, ${rightParsed.stats.findingWarnings} warnings)`,
    `- Added: ${added.length} · Removed: ${removed.length} · Changed: ${changed.length}`,
    '',
  ];
  if (changed.length) {
    out.push('## Changed Settings', '', '| Setting | Baseline | Target |', '| --- | --- | --- |');
    for (const c of changed) out.push(`| \`${c.k}\` | \`${c.a}\` | \`${c.b}\` |`);
    out.push('');
  }
  if (added.length) {
    out.push('## Added Settings', '');
    for (const a of added) out.push(`- \`${a.k}\`: \`${a.v}\``);
    out.push('');
  }
  if (removed.length) {
    out.push('## Removed Settings', '');
    for (const r of removed) out.push(`- \`${r.k}\`: \`${r.v}\``);
    out.push('');
  }
  return out.join('\n');
}

function csvEsc(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildInventoryCsv(parsed) {
  const lines = ['line,name,scope,kind,value,security,errors,warnings'];
  for (const r of parsed.rows) {
    lines.push([r.line, r.name, r.scope, r.kind, r.value, r.security, r.errorCount, r.warningCount].map(csvEsc).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function buildInventoryMarkdown(parsed, fileName) {
  const out = [
    `# Ollama & vLLM Model Inventory: ${fileName}`,
    '',
    `- Format: ${parsed.meta.format}`,
    `- Directives: ${parsed.stats.rowCount}`,
    `- Models: ${parsed.stats.modelCount}`,
    `- Findings: ${parsed.stats.findingErrors} errors, ${parsed.stats.findingWarnings} warnings`,
    '',
    '| Line | Setting | Kind | Value | Risk |',
    '| ---: | --- | --- | --- | --- |',
  ];
  for (const r of parsed.rows) {
    out.push(`| ${r.line} | \`${r.name}\` | ${r.kind} | \`${String(r.value).replace(/\|/g, '\\|')}\` | ${r.risk} |`);
  }
  out.push('');
  return out.join('\n');
}

module.exports = {
  detectFormat,
  estimateVram,
  isHardcodedSecret,
  maskSecret,
  parseLlmConfig,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildInventoryCsv,
  buildInventoryMarkdown,
};
