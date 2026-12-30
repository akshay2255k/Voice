'use strict';

const pp = require('./providerPool');

module.exports = {
  getPoolEntries: (req, opts) => pp.getProviderEntries('gemini', req, opts),
  getPoolSummary: (req, opts) => pp.getProviderSummary('gemini', req, opts),
  resetCooldowns: (req) => pp.resetProviderCooldowns('gemini', req),
  resetAllStateForTests: pp.resetAllStateForTests,
  runWithKeyPool: (req, op, opts) => pp.runWithProviderPool('gemini', req, op, opts),
  detectKeyFormat: pp.detectKeyFormat,
  maskKey: pp.maskKey
};
