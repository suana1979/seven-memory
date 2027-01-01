# Changelog
## 2.1.0
- 性能：内存缓存（size+mtime 失效、增量更新）+ 倒排索引搜索 + 分词缓存 + 批量 append；10 万条搜索 p95 从 16.8s 降到约 200ms，写入从 0.4 条/秒升到约 1100 条/秒。API 与存储格式不变，搜索分数与旧版逐分一致。
- 新增 bench/benchmark.js 可复现基准与 docs/benchmarks.md 深度性能报告（1k/10k/50k/100k）。
## 2.0.0
- 重写为零依赖本地优先长期记忆系统：核心库（双时态/去重/冲突取代）、BM25 中英混合检索、episode+consolidate 梦境巩固、CLI、MCP server（10 工具）。
- node:test 自动化测试 + GitHub Actions CI（Node 18/20/22）。
- 移除 postinstall 与 fs/path/os 占位依赖；删除垃圾文件与个人示例配置；旧脚本（install/monitoring/performance/test-automation 等）退役，功能由 src/ 承接。
## 1.0.0
- 7 层概念文档 + Markdown 记忆 CRUD 脚本。
