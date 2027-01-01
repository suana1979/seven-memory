---
name: seven-memory
description: "Local-first long-term memory for agents. Use to remember durable facts/preferences/decisions across sessions, search past memories (Chinese/English), and consolidate session logs. Zero dependencies, no API key."
---

# Seven Memory

Store: `.seven-memory/` in the project (or `$SEVEN_MEMORY_DIR`). Prefer MCP tools when available (`memory_remember`, `memory_search`, `memory_context`, `memory_remember_episode`, `memory_consolidate`); otherwise use the CLI:

```bash
node /path/to/seven-memory/src/cli.js context --max-chars 2000   # at session start
node /path/to/seven-memory/src/cli.js add "<fact>" --kind preference --slot profile::style
node /path/to/seven-memory/src/cli.js search "<query>"
node /path/to/seven-memory/src/cli.js episode "<session log>"    # at session end
node /path/to/seven-memory/src/cli.js consolidate                # periodic dream
```

Rules:
- Remember only durable facts, preferences, decisions — not transient chat.
- Use a stable `slot` (topic::sub_topic) for facts that change; new value supersedes old with history kept.
- Never store secrets, passwords, or API keys.
- Search before asking the user to repeat known information.
