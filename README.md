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
- **演习**：可做指定演习任务，并尽量带上优先练级名单中的舰娘，也可保存固定阵容练级。使用第一舰队，按北京时间 02:00 和 14:00 刷新。本轮可挑战的对手打完后，重启 poi 也不会在刷新前重试。
- **任务**：支持接取、领奖和开发建造日常。连续出击任务使用 brainoff 模拟，可按方案应用逐点阵型和夜战设置。预计 Boss 胜率低于 30% 或无法确认时，提示并跳过。自选奖励由玩家选择。

### 依赖

- **远征**：识别、派遣和回收使用 poi 的游戏数据和画面，无需另装插件。推荐在 poi 插件管理器安装 `poi-plugin-ezexped`，用于编队校验和大成功规则。未安装或加载失败时，kan-auto 使用覆盖范围较小的内置规则。
- **连续出击任务**：需要 [BrainOff（poi-plugin-brainoff）](https://github.com/Sasye/kc-BrainOff) 和它导出的港区快照。安装后回一次母港，确认 BrainOff 已导出快照。kan-auto 优先读取 `plugins-extra` 中的本地版本，其次读取通过 poi 插件管理器安装的版本。
- **任务资料**：推荐在 poi 插件管理器安装 `poi-plugin-quest-planner`，用于读取更多任务名称、条件和代号。缺少时只使用内置任务资料和游戏任务编号。

在「演习」页选择模式并配置阵容后，再打开演习和总开关。任务模式会核对编成和任务栏，自选奖励留给玩家。固定模式保留舰娘当前装备。

### 安装与使用

1. 将仓库克隆为 `poi-plugin-kan-auto`，放入 poi 的插件目录。在 Windows 上可使用 `%APPDATA%\poi\plugins-extra\node_modules`。
2. 按所需功能安装上面的依赖，重启 poi 并打开「自动提督」。
3. 配置需要的模块。需要标定的功能可从「设置 → 工具入口 → 画面校准」进入。建议先单项试跑、查看日志，再打开其他模块。

## English

**kan-auto** is a KanColle automation plugin for poi.

- **Expeditions**: Finds standard expeditions by area, page, and number without per-expedition calibration. It can dispatch fleets and collect reports, with an expedition and fleet check before dispatch.
- **Fleet and equipment**: Applies fleet and equipment plans and resupplies ships. It prioritizes inventory gear and protects equipment already mounted on other ships in the same fleet. It supports equipment changes in unlocked reinforcement slots.
- **Sorties and repairs**: Supports repeated sorties, fleet rotation, resupply, and repairs. It stops advancement when a ship is heavily damaged, and regular docking can skip fleets queued to sortie.
- **Exercises**: Complete a selected exercise quest while fitting in as many priority trainees as the quest allows, or train with a saved lineup. Exercises use Fleet 1 and reset at 02:00 and 14:00 China Standard Time. Once all opponents have been played, kan-auto waits for the next reset even if poi restarts.
- **Quests**: Accepts quests, claims rewards, and runs daily development and construction. Sortie quest chains use brainoff simulations and can apply the plan's per-node formation and night battle settings. A quest is skipped with a notice if its predicted boss win rate is below 30% or cannot be determined. Players select choice rewards.

### Dependencies

- **Expeditions**: Recognition, dispatch, and report collection use poi's game data and screen. Install `poi-plugin-ezexped` through poi's plugin manager for fleet checks and great success rules. If ezexped is missing or fails to load, kan-auto uses its built-in rules, which cover fewer cases.
- **Sortie quest chains**: Require [BrainOff (poi-plugin-brainoff)](https://github.com/Sasye/kc-BrainOff) and a port snapshot exported by it. After installation, return to port and confirm the snapshot was exported. Kan-auto looks for a local copy in `plugins-extra` first, then checks for the copy installed through poi's plugin manager.
- **Quest data**: Install `poi-plugin-quest-planner` through poi's plugin manager for more quest names, requirements, and codes. Without it, kan-auto uses built-in quest data and in-game quest IDs.

Choose a mode and configure the fleet in the Exercises tab, then enable Exercises and the master switch. Quest mode checks fleet requirements and the quest list. Players select choice rewards, and fixed lineups keep their current equipment.

### Installation and use

1. Clone the repository as `poi-plugin-kan-auto` in poi's plugin directory. On Windows, you can use `%APPDATA%\poi\plugins-extra\node_modules`.
2. Install the dependencies for the features you want, then restart poi and open **自动提督 (Admiral Automation)**.
3. Configure the modules you want to use. For features that require screen calibration, open **Settings → Tools → Screen Calibration**. Run one module first and check its logs before enabling others.
