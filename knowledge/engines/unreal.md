# Unreal Engine 4 / 5 配置说明

## 配置文件位置

UE 游戏的配置文件通常位于：

| 情形 | 路径 |
| --- | --- |
| 打包游戏（推荐） | `%LOCALAPPDATA%\<Project>\Saved\Config\WindowsNoEditor\GameUserSettings.ini` |
| 同上，部分版本 | `%LOCALAPPDATA%\<Project>\Saved\Config\Windows\GameUserSettings.ini` |
| 安装目录内 | `<Install>\<Project>\Saved\Config\WindowsNoEditor\` |
| 文档目录 | `%USERPROFILE%\Documents\My Games\<Project>\Saved\Config\WindowsNoEditor\` |

`<Project>` 必须来自本地证据：`.uproject` 文件名，或（没有 `.uproject` 时）可执行文件
名。Game Tuner 只采用**已存在**的目录，不会凭游戏名拼接路径。

`Engine.ini`（`[SystemSettings]` 的 `r.*`）与 `Scalability.ini` 也会被索引，但第一版
只对 `GameUserSettings.ini` 中的 `sg.*` 做修改。

## 关键 section 与键

```ini
[/Script/Engine.GameUserSettings]
sg.TextureQuality=3        ; 0..3
sg.ShadowQuality=3
sg.PostProcessQuality=3
sg.EffectsQuality=3
sg.ViewDistanceQuality=3
sg.FoliageQuality=3
sg.AntiAliasingQuality=3
FrameRateLimit=0.000000    ; 0 = 不限制
bUseVSync=False
```

UE5 还可能有 `sg.ReflectionQuality`、`sg.GlobalIlluminationQuality`、`sg.ShadingQuality`。

注意：

- 这些键只在**使用默认 ScalabilityGroups 的项目**里生效。大量商业游戏会派生自己的
  `UDeveloperSettings`（例如 `[/Script/Phoenix.PhoenixGameSettings]`），此时通用键
  不存在或不生效。
- 游戏可能在启动时覆盖 `GameUserSettings.ini`（尤其是分辨率、全屏、垂直同步）。
- 某些游戏只读 `Engine.ini` 的 `[SystemSettings]`，需要逐款确认。

## 编码与格式

- UE 通常写 UTF-16LE（带 BOM），部分游戏写 UTF-8。
- 注释以 `;` 或 `#` 开头。
- 允许重复 section；同一 section 内重复 key 属于异常，Game Tuner 会拒绝写入。
- `+Key=Value` 等数组操作不参与修改。

## 写入安全

- 只在游戏完全退出后写入；UE 在运行时会缓存设置并在退出时覆写文件。
- 修改前备份原始字节并校验哈希。
- 写入后重新解析并校验：计划中的每个值都存在、原有键未丢失、无重复键。
- 任何一项不满足就自动恢复备份。

## 逐款验证清单

1. 确认安装目录与可执行文件来自启动器清单或进程路径；
2. 确认 `.uproject` / `Engine` 目录 / IoStore 容器等引擎证据；
3. 确认游戏实际读取的配置文件（改一个无害值，重启游戏观察是否保留）；
4. 记录允许修改的键、取值范围与效果；
5. 用备份恢复验证可回滚；
6. 在 `knowledge/games/<id>.json` 中填写 `verified: true` 与证据。
