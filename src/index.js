'use strict';
const { SevenMemory, tokenize, detectSecret, KINDS, STATUSES } = require('./memory');
module.exports = { SevenMemory, tokenize, detectSecret, KINDS, STATUSES,
  createMemory: (dir) => { const m = new SevenMemory(dir); m.init(); return m; } };
