# Changelog
## 2.0.0
- 重写为零依赖本地优先长期记忆系统：核心库（双时态/去重/冲突取代）、BM25 中英混合检索、episode+consolidate 梦境巩固、CLI、MCP server（10 工具）。
- node:test 自动化测试 + GitHub Actions CI（Node 18/20/22）。
- 移除 postinstall 与 fs/path/os 占位依赖；删除垃圾文件与个人示例配置；旧脚本（install/monitoring/performance/test-automation 等）退役，功能由 src/ 承接。
## 1.0.0
- 7 层概念文档 + Markdown 记忆 CRUD 脚本。
