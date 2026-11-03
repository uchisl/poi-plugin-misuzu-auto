# 工具调用损坏 —— 成因与防御

## 现象
偶发地，一次工具调用的参数会退化：闭合标签反复输出、整块参数被复制粘贴、
一个 edit/write 里塞进几百个重复的 `<parameter>`，最后要么工具失败、要么把
垃圾写进源文件。

## 成因（已确认）
损坏发生在我这一侧的生成环节，触发条件稳定且可预测：

1. **单个工具调用的参数体过长** —— 越长的参数越容易在尾部开始重复。
2. **参数内容与工具封装格式同形** —— 参数里出现成对的尖括号标签、
   嵌套引号、反引号、`\r\n` 时，模型容易退化成反复输出闭合标签。
3. **一条消息里并行发多个重参数调用** —— 信封叠加放大出错面。

这不是插件 bug，也不是“偶发运气”，而是长参数 + 信封样内容的必然退化。

## 防御（已落地，不靠“下次注意”）

### 1. 参数永远短、永远干净
- 不把超过 ~30 行的代码块直接塞进工具参数。大文件分多次小 edit，
  或用 `tools/*.js` 脚本生成。
- 参数里绝不出现字面量的信封标记（用 `String.fromCharCode` 拼需要检测的 needle）。
- 复杂命令写成脚本文件再 `node` 运行，不用 PowerShell 长 here-string
  （它既长又带引号/反引号，是重灾区）。

### 2. tools/guard.js —— 提交前强制闸门
扫描 `src/` 与 `test/` 下全部 `.js`，检查：
- 信封/工具调用标记泄漏（needle 用字符码拼，脚本自身不含字面量）
- `<parameter` 异常重复（粘贴的工具参数块）
- CRLF 行尾（测试用 `\n` 匹配源码，CRLF 会造成假失败）
- 空文件
- `node --check` 语法错误

任一命中 → 退出码 1，阻断提交。

### 3. 提交钩子
`tools/install-hooks.js` 把 `tools/pre-commit` 装进 `.git/hooks/pre-commit`。
重新克隆后必须重跑一次：
```
node tools/install-hooks.js
```
钩子必须以 LF、无 BOM 写入，否则 git 报
“cannot spawn .git/hooks/pre-commit: No such file or directory”。

### 4. 每次提交后的自检顺序
1. `node tools/check.js` → `guard` 必须 `GUARD OK`，测试通过数只能增加
2. 提交消息用 `git commit -F <msgfile>`（多行中文消息不内联）

`tools/check.js` 一条命令跑完闸门 + 全部测试，退出码非零即不健康，
可作为提交前/重启 poi 前的唯一检查。

## 实测
- `guard.js` 对故意写入的伪造损坏文件报 `GUARD FAILED` 并给出具体文件+原因；
  git 层面确认 `commit blocked`。
- 全量测试 552 通过 / 0 失败 / 1 跳过（clickguard 需在 poi 内跑）。
