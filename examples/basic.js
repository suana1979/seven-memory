const { createMemory } = require('../src/index');
const mem = createMemory(process.env.SEVEN_MEMORY_DIR || './.seven-memory');
mem.remember({ content: '用户偏好用表格汇报，数字要具体', kind: 'preference', importance: 0.9, slot: 'profile::report-style' });
mem.rememberEpisode({ content: '- 记住：项目只用免费资源，不接付费 API' });
console.log(mem.consolidate());
console.log(mem.search('汇报'));
console.log(mem.context({ maxChars: 1000 }));
