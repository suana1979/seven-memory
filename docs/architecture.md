# 架构说明

## 数据模型
每条记忆：`id, version, kind, content, subject/predicate/object, slot, entities, tags, importance(0..1), confidence, source, validAt, invalidAt, createdAt, updatedAt, expiredAt, supersedes, supersededBy, status(active|superseded|archived|quarantined), accessCount, lastAccessedAt, contentHash`。

## 写入路径
1. 密钥检测 → 拒绝疑似凭证。2. contentHash 幂等去重。3. 同 slot 冲突 → 旧事实关版（superseded + invalidAt/expiredAt），新事实记录 supersedes。4. 只追加 JSONL + fsync；索引 MEMORY.md 原子重写。

## 检索
BM25（k1=1.5,b=0.75）×(0.7+0.6·重要性)×(0.85+0.3·新近度)，新近度 = exp(-天数/180)，只影响排序不删数据。分词：ASCII 词 + Intl.Segmenter 中文词 + CJK bigram；entities/tags ×3、subject/predicate/object ×2 加权。`asOf` 按 validAt/invalidAt 过滤历史真值。

## 巩固（dream）
episode 只追加；consolidate 提炼项目符号行与标记行（记住/偏好/决定/事实/remember/prefer/decided）为 semantic 记忆（来源带 episodeId），归档「>365 天 + 重要性<0.2 + 从未访问」的 active 记忆，episode 标记 consolidated。dry-run 只报告。

## 取舍
零依赖意味着无向量语义检索：同义改写靠标签/实体与调用方智能体补写。需要语义检索时走路线图的可选 embedding 插件，不进核心。
