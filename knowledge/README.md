# 游戏知识库

这个目录存放**按游戏和版本区分**的参数白名单。Game Tuner 只有在某款游戏存在
`verified: true` 的条目、且引擎版本命中 `engineVersions` 时，才允许为该游戏生成
可写入的修改计划。

## 目录结构

```text
knowledge/
├── engines/     # 引擎级说明（UE4/UE5 的参数含义、风险与适用边界）
├── games/       # 每个游戏一个 JSON：识别规则 + 白名单参数 + 验证信息
└── hardware/    # 硬件评分口径与分档说明
```

## 新增一款已验证游戏

1. 复制 `games/example-ue5-game.json` 为新文件，文件名使用游戏 id，例如
   `games/elden-ring.json`。
2. 修改 `id`、`name`、`engine`，并填写 `match`：至少一条可复核的证据
   （Steam AppID / Epic AppName / 可执行文件名 / `.uproject` 项目名）。
3. 在真实安装上确认配置文件路径，把**确实存在、且确认会被游戏采纳**的键写进
   `settings`，给出 `tiers` 与取值范围。
4. 真机验证：读取 → 预览 → 重启游戏观察画质/帧率 → 用备份恢复；确认可回滚。
5. 填写 `verified: true`、`verifiedAt`、`verifiedBy`、`evidence`。缺任何一项，
   加载器会把该条目标记为未验证（写入仍被拒绝）。

## 规则

- 不能因为游戏使用 Unreal Engine 就假设所有 UE 游戏共享同一套参数。
- `match` 不命中时游戏显示为「未适配」，只能只读查看。
- 不确定的参数不要写入白名单；`heuristic: true` 表示该参数在不同游戏里行为可能不同。
