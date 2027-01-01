# 集成说明

## 通用 MCP（推荐）
```json
{ "mcpServers": { "seven-memory": {
  "command": "node",
  "args": ["/path/to/seven-memory/src/cli.js", "mcp"],
  "env": { "SEVEN_MEMORY_DIR": "/path/to/your/.seven-memory" } } } }
```
智能体工作流：会话开始 `memory_context` 注入；学到持久事实 `memory_remember`（带 slot 可自动取代旧事实）；会话结束 `memory_remember_episode` 存日志；定时 `memory_consolidate`。

## OpenClaw / OpenCode
两者均支持 MCP server 配置，把上面 JSON 放入各自的 MCP 配置段即可（字段名以各自文档为准）。也可不用 MCP：把 `SKILL.md` 放入技能目录，智能体按技能说明调用 CLI。旧版 `.openclaw/`、`.opencode/` 示例配置已移除，避免个人路径与过期字段误导。

## 定时巩固（cron 示例）
```cron
30 3 * * *  cd /path/to/project && node /path/to/seven-memory/src/cli.js consolidate >> /tmp/seven-memory-dream.log 2>&1
```

## Obsidian / git
`.seven-memory/` 是纯文本，可直接纳入 git 或 Obsidian 库管理；`core.md` 可手改，`MEMORY.md` 为生成索引勿手改，`memories.jsonl` 建议只通过 CLI/MCP 修改。
