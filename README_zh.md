# pi-prism-status-bar

为 [pi](https://pi.dev) 编码代理打造的三行状态栏：身份、本轮工具、运行时——自带**十档速度配色的 tokens/s 仪表**。

```
 GLM-5.4(high) 󰆼 █░░░░░░░░░ 13.8% 󰉋 .pi  main
󱁤  ✓ bash ×16 · ✓ web-search-prime_web_search_prime ×1 · ✗ bash ×1 · ◐ read 3.0s
󰐰  ✓ 3m 24s · cache 98% · turns 13 · 󰥔 2h 32m · 󱁤 84 · 󰊄 3.9M ·  ▃█▂▃▄▄▆▁▁█▆▂ 96 tps · μ 94 · p95 115
```

流式生成期间 tps 段切换为实时仪表：`⠹ ▕███████▋···▏ 47 tps`（首个 token 到达前显示 `⠹ ▕···········▏ -- tps`）。

## 安装

```bash
pi install npm:pi-prism-status-bar
```

需要 pi ≥ 1.7（已在 1.7.0 验证）；默认图标需要 [Nerd Font](https://www.nerdfonts.com/)（或设置 `"icons": "ascii"`）。不要与其他 footer 扩展（pi-statusline、pi-footer 等）同时启用——后调用 `setFooter` 的生效。

## 显示内容

| 行 | 内容 |
|---|---|
| 1 身份 | 模型、thinking 等级（主题渐变色）、context 进度条 + 百分比（`warn` / `danger` 阈值变色）、目录、git 分支 |
| 2 工具 | 本轮工具调用按 (名称, 成败) 分组（`✓` / `✗` / `◐` 带耗时），超过 `maxGroups` 折叠为 `+N`；被 Esc 中断的工具不计为失败 |
| 3 运行时 | 运行状态与耗时、上轮 cache 命中率、LLM 回合数、会话时长、会话工具数、会话 tokens、tps |

窄终端下每行按重要度依次丢弃，永不折行。

## 速度分级

| tps | 档位 | 颜色（dark / light） |
|---|---|---|
| 0–39 | 低速 Slow | `#ff6b57` / `#d8482f` |
| 40–69 | 一般 Moderate | `#f5b944` / `#b6791a` |
| 70–149 | 流畅 Smooth | `#3ecf8e` / `#0f9d6c` |
| 150–199 | 较快 Brisk | `#2dd4bf` / `#087d74` |
| 200–299 | 快速 Fast | `#38bdf8` / `#0875a8` |
| 300–499 | 高速 Rapid | `#6d9fff` / `#405fd0` |
| 500–799 | 极速 Very fast | `#9b8cff` / `#6249c6` |
| 800–999 | 超高速 Extreme | `#bb86fc` / `#8042bd` |
| 1000–1999 | 极高速 Hyper | `#d88cff` / `#9638a8` |
| ≥ 2000 | Ultra | 渐变 `#60a5fa → #a78bfa → #c084fc` / `#3156cb → #6746d2 → #9139bf`，加 `✦`（渐变仅 truecolor，否则为中间色的纯色） |

配色随主题明暗自动切换变体。

## 配置

配置写在 `~/.pi/agent/settings.json`（或项目级 `.pi/settings.json`）的 `piPrism` 下，所有键可选；非法值回退默认，并合并为一条警告提示。

```json
{
  "piPrism": {
    "enabled": true,
    "icons": "nerd",
    "context": { "warn": 50, "danger": 80, "barWidth": 10 },
    "cache": { "good": 80, "ok": 50 },
    "tools": { "maxGroups": 4 },
    "tps": { "enabled": true, "sparkline": 12, "gauge": 11 }
  }
}
```

| 键 | 默认 | 范围 | 含义 |
|---|---|---|---|
| `enabled` | `true` | boolean | `false` 恢复 pi 原生 footer |
| `icons` | `"nerd"` | `"nerd"` \| `"ascii"` | `ascii` 无需 Nerd Font |
| `context.warn` / `context.danger` | 50 / 80 | 0–100 | 进度条变色阈值（%） |
| `context.barWidth` | 10 | 3–20 | 进度条格数 |
| `cache.good` / `cache.ok` | 80 / 50 | 0–100 | 命中率变色阈值（%） |
| `tools.maxGroups` | 4 | 1–10 | 折叠为 `+N` 前显示的分组数 |
| `tps.enabled` | `true` | boolean | 关闭测量与 tps 段 |
| `tps.sparkline` | 12 | 4–24 | 迷你图格数 |
| `tps.gauge` | 11 | 5–20 | 实时仪表格数 |

## 命令

- `/prism` — 配置摘要、真实配色的速度分级表、当前 avg / μ / p95（任意键关闭）
- `/prism on` / `/prism off` — 显示 / 恢复 pi 原生 footer（仅当前会话，不写回设置）
- `/prism reload` — 重新读取设置（速度采样器会重启，avg / μ / p95 重新累计）

## tps 测量方式

按每条 assistant 消息、从**首个 delta 到达**起算（排除首 token 延迟），流式期间 text / thinking / tool-call 增量按 `chars / 4` 估算，消息结束时用 provider 的 `usage.output` 校正；短于 0.1 秒的消息不采样。`avg` 为 60 秒滚动窗口，`μ` 与 `p95` 为全会话。实时仪表量程取会话峰值，下限 40 tps。

## 许可

MIT。tps 算法参考 [vskrch/pi-tps-meter](https://github.com/vskrch/pi-tps-meter)（MIT）。
