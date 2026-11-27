'use strict';
module.exports = {
  prefix: 'zovoLlmview',
  triesKey: 'zovoLlmview.proTrial',
  slot: '#protools',
  tools: [
    { id: 'auditLlmConfig', title: 'Audit Ollama & vLLM config security', command: 'zovoLlmview.auditLlmConfig' },
    { id: 'diffLlmConfigs', title: 'Compare two Ollama or vLLM configs', command: 'zovoLlmview.diffLlmConfigs' },
    { id: 'exportLlmInventory', title: 'Export Ollama & vLLM model inventory', command: 'zovoLlmview.exportLlmInventory' },
  ],
};
