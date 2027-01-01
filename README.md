# Seven Memory — 智能体长期记忆系统

> 本地优先、零依赖、零付费的智能体长期记忆：事实带有效期、新事实取代旧事实并留痕、中文混合检索、梦境巩固、CLI + MCP 开箱可用。

English: Local-first, zero-dependency long-term memory for AI agents. Bi-temporal facts, supersede-with-history, hybrid Chinese/English BM25 search, dream consolidation, CLI + MCP server. Node.js ≥ 18, no API key, no cloud.

## 快速开始（5 分钟）

```bash
git clone https://github.com/suana1979/seven-memory.git
cd seven-memory
npm test                      # 11 项自动化测试，应全部通过

node src/cli.js init
node src/cli.js add "主公是价值投资者，只测免费模型" --kind preference --importance 0.9 --slot policy::models
node src/cli.js add "主公改测付费模型了" --kind preference --slot policy::models   # 旧事实被取代、留痕不删
node src/cli.js search "免费模型"
node src/cli.js context --max-chars 2000    # 生成可注入提示词的上下文包
node src/cli.js stats
```

数据存在当前目录 `.seven-memory/`（可用 `--dir` 或环境变量 `SEVEN_MEMORY_DIR` 指定）：

| 文件 | 说明 |
|---|---|
| `memories.jsonl` | 记忆真源，只追加、带版本，人可读、可 git 管理 |
| `episodes.jsonl` | 原始会话日志（巩固的原料） |
| `core.md` | 核心记忆块（上限 4000 字，始终注入） |
| `MEMORY.md` | 自动生成的索引（派生文件，不要手改） |
| `audit.jsonl` | 写入审计日志 |

## 核心能力

- **双时态事实**：`validAt/invalidAt`（世界何时为真）+ `createdAt/expiredAt`（系统何时学到/被取代）；`search --as-of <时间>` 可查「当时以为的事实」。
- **去重与冲突**：相同内容幂等去重；同 `slot`（`topic::sub_topic`）新事实自动取代旧事实，旧事实标记 `superseded` 保留历史，永不硬删（只有显式 `forget` 才删，且支持 `--dry-run`）。
- **混合检索**：BM25 + 重要性 + 新近度衰减；中文用 `Intl.Segmenter` 分词 + 双字组（bigram）兜底，中英混排可用；实体/标签字段加权。
- **记忆类型**：`fact / preference / event / decision / semantic / episodic / procedural`，带重要性、置信度、来源、标签、实体。
- **梦境巩固（dream）**：`episode` 记录会话日志，`consolidate` 提炼带标记的持久记忆（项目符号行、记住/偏好/决定…）、归档陈旧低价值记忆；`--dry-run` 先预览；可挂 cron 定时跑。确定性规则、不需要 LLM 和 Key；抽取判断也可由调用方智能体经 MCP 直接写入结构化事实。
- **安全**：疑似密钥/凭证拒绝写入；记忆 id 路径穿越防护；原子写入 + fsync；损坏的 JSONL 行自动跳过不丢其余数据；无 postinstall、不改用户环境。

## CLI

```bash
seven-memory init | add | search | list | get | update | forget
seven-memory episode | consolidate | context | core | stats
seven-memory export | import | doctor | mcp
seven-memory help
```

## MCP（智能体直接调用）

```bash
node src/cli.js mcp     # stdio JSON-RPC，零依赖手写实现
```

工具（10 个）：`memory_remember`、`memory_remember_episode`、`memory_search`（含 `as_of`）、`memory_context`、`memory_get`、`memory_list`、`memory_update`、`memory_forget`、`memory_consolidate`、`memory_stats`。

MCP 客户端配置示例（OpenClaw / OpenCode / Claude Code 等通用格式，细节见 [docs/integrations.md](docs/integrations.md)）：

```json
{ "mcpServers": { "seven-memory": {
  "command": "node",
  "args": ["/path/to/seven-memory/src/cli.js", "mcp"],
  "env": { "SEVEN_MEMORY_DIR": "/path/to/your/.seven-memory" } } } }
```

## 库用法

```js
const { createMemory } = require('seven-memory');
const mem = createMemory('./.seven-memory');
mem.remember({ content: '用户偏好表格汇报', kind: 'preference', importance: 0.8 });
console.log(mem.search('汇报偏好'));
console.log(mem.context({ maxChars: 2000 }));
```

## 7 层概念与本实现

原项目以 Claude Code 7 层记忆架构为灵感。L1/L2/L4（工具结果落盘、微压缩、全量压缩）与 L7（跨智能体通信）是宿主运行时内部机制，独立库无法替代，保留为设计文档（`layer-*/SKILL.md`）；本库真正实现的是可独立落地的部分：

| 层 | 本实现 |
|---|---|
| L3 会话记忆 | `episode` 原始日志 + `core.md` 核心块 |
| L5 自动提取 | MCP/CLI 结构化写入 + 去重/冲突消解 |
| L6 梦境巩固 | `consolidate` 提炼、归档、衰减排序 |
| 检索（贯穿） | BM25 混合排序 + 双时态 `as_of` 查询 |

## 与同类项目对比

设计借鉴（未抄代码）：[mem0](https://github.com/mem0ai/mem0)（ADD-only 写入）、[Graphiti](https://github.com/getzep/graphiti)（双时态、关旧边不删）、[Letta](https://github.com/letta-ai/letta)（core block 上限）、[LangMem](https://github.com/langchain-ai/langmem)（语义/情景/程序分类）、[basic-memory](https://github.com/basicmachines-co/basic-memory) 与 [mcp-memory-service](https://github.com/doobidoo/mcp-memory-service)（本地文件 + MCP + 巩固）。区别：本项目零依赖、零 Key、中文检索优先、单机文件存储；不做向量/图数据库、不做云同步多租户。架构细节见 [docs/architecture.md](docs/architecture.md)。

## 路线图

- [ ] 可选 embedding 插件接口（本地模型，默认关）
- [ ] 实体别名表与 1–2 跳关联检索
- [ ] 语义矛盾标记待裁决队列（quarantine）
- [ ] 自建评测集：知识更新 / 时序 / 中文 recall@5 / 拒答
- [ ] Obsidian 双向同步（Markdown 镜像）

## 许可证

MIT。不要把密钥、密码等敏感信息写入记忆；系统会拦截疑似凭证，但不能替代你的判断。
