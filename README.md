> **免责声明**：本插件违反《舰队 Collection》的游戏准则。使用本插件产生的一切后果，包括账号受限或封禁，均由使用者自行承担。
>
> **Disclaimer**: This plugin violates the KanColle game rules. You are solely responsible for all consequences of using it, including account restrictions or bans.

本插件完全由 AI 编写，使用的模型包括但不限于 ds4.1、hy4、gemini4 和 gpt6.3，仍可能有 bug，正在逐步改进。

This plugin was written entirely by AI using models including ds4.1, hy4, gemini4, and gpt6.3. Expect some bugs as development continues.

# poi-plugin-kan-auto（自动提督）

[简体中文](#简体中文) · [English](#english)

## 简体中文

**kan-auto** 是 poi 的《舰队 Collection》自动化插件。

- **远征**：自动识别普通远征的海域、页码和编号，无需逐项标定。可自动派遣、回收，派遣前复核远征和舰队。
- **编队与换装**：按方案编队、补给和换装，优先使用仓库装备，保护同队舰娘已装的装备。支持已开孔舰娘的补强增设换装。
- **出击与修理**：支持周回、舰队轮换、补给、修理和大破停进。普通入渠可避开待出击舰队。
- **任务**：支持接取、领奖和开发建造日常。连续出击任务使用 brainoff 模拟，可按方案应用逐点阵型和夜战设置。预计 Boss 胜率低于 30% 或无法确认时，提示并跳过。自选奖励由玩家选择。

### 安装与使用

1. 将仓库克隆为 `poi-plugin-kan-auto`，放入 poi 的插件目录。在 Windows 上可使用 `%APPDATA%\poi\plugins-extra\node_modules`。
2. 重启 poi，打开「自动提督」。使用连续出击任务前，先安装并配置 brainoff。
3. 配置需要的模块。需要标定的功能可从「设置 → 工具入口 → 画面校准」进入。建议先单项试跑、查看日志，再打开其他模块。

## English

**kan-auto** is a KanColle automation plugin for poi.

- **Expeditions**: Finds standard expeditions by area, page, and number without per-expedition calibration. It can dispatch fleets and collect reports, with an expedition and fleet check before dispatch.
- **Fleet and equipment**: Applies fleet and equipment plans and resupplies ships. It prioritizes inventory gear and protects equipment already mounted on other ships in the same fleet. It supports equipment changes in unlocked reinforcement slots.
- **Sorties and repairs**: Supports repeated sorties, fleet rotation, resupply, and repairs. It stops advancement when a ship is heavily damaged, and regular docking can skip fleets queued to sortie.
- **Quests**: Accepts quests, claims rewards, and runs daily development and construction. Sortie quest chains use brainoff simulations and can apply the plan's per-node formation and night battle settings. A quest is skipped with a notice if its predicted boss win rate is below 30% or cannot be determined. Players select choice rewards.

### Installation and use

1. Clone the repository as `poi-plugin-kan-auto` in poi's plugin directory. On Windows, you can use `%APPDATA%\poi\plugins-extra\node_modules`.
2. Restart poi and open **自动提督 (Admiral Automation)**. Install and configure brainoff before using sortie quest chains.
3. Configure the modules you want to use. For features that require screen calibration, open **Settings → Tools → Screen Calibration**. Run one module first and check its logs before enabling others.
