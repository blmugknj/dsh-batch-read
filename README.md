# @bmgn/dsh-batch-read

零依赖 DSH 插件：一次工具调用批量读取多个文件或行范围，带行号、总字符预算与截断提示，替代多次单文件 read 调用。

## 为什么做这个

对比 dsh-ops 后，真正值得自制的低垂果实是「批量文件读取」：
- 官方 `read` 一次只读一个文件/范围；读 N 个文件需要 N 次工具调用/结果往返。
- dsh-ops 的 `ops_read_files`（见其 docs/file-batching.md）一次可读 1–32 个 UTF-8 范围，用一次调用完成。
- 本插件用约 200 行、零依赖重现这个核心价值：`read_files`；不包含 dsh-ops 的 spill 分页、动态工具目录、自带预设等重资产。

## 用法（安装到 profile 后）

```json
{ "items": [
  { "path": "docs/TOOLS.md", "start": 1, "end": 40, "label": "TOOLS" },
  { "path": "docs/plugin-checklist.md", "start": 1, "end": 30 }
], "maxChars": 24000 }
```

- `items`：1–32 项；`start` 1-based（默认 1），`end` 省略时最多读 200 行；`label` 可选。
- `maxChars`：200–120000（默认 24000）；超出预算时截断并标明剩余未显示项。所有输出分支（正文行、错误、空文件、超长 header、截断提示）统一扣减预算，保证 `charsReturned <= maxChars`。
- `cwd`：可选，相对路径基准（默认取 DSH 当前会话目录；无会话或目录服务时使用 `process.cwd()`）。
- 不存在的文件按项返回 `ERROR: ...`，不中断其他项；空文件标记 `(empty file)`；`start` 超过文件总行数时返回 `start beyond EOF` 标记（不钳到末行）并置 `truncated: true`。

## 文件

- `index.js` — 插件入口：导出 `name`/`inject`/`apply`；用 `ctx.tools.register({ name:'read_files', ... })`（与社区插件 dsh-read-url 相同模式，不需要 import 宿主包）。
- `cordis.patch.yml` — 插入插件行（id `batch-read`，name `@bmgn/dsh-batch-read`）。
- `test/unit.test.mjs` — 14 个用例（验证/多文件行范围/边界/预算/注册/schema 子集）。
- `package.json` — 0 运行时依赖，version 0.2.3，engines.dsh `>=0.3.0-rc.2 <0.5.0-0`。

## 兼容性

- `engines.dsh` 覆盖 DSH 0.3.0-rc.2 到 0.4.x（含 0.4.0-rc.1 与 0.4.0；DSH 用 `semver.includePrerelease: true` 判定）。
- 工具 `parameters` / `output.schema` 只使用 DSH 0.4.0 raw JSON Schema 子集允许的关键字（type/properties/required/additionalProperties/items/enum/const + annotations）；`minItems/maxItems/minimum/maximum` 等限制由 `validateArgs()` 在运行时强制。

## 测试

```bash
node --check index.js
node test/unit.test.mjs
```

## 安装

将本目录作为 DSH desktop profile 的本地依赖（`link:` 或 `file:`），并把 `@bmgn/dsh-batch-read` 加入 `dsh.profile.bundles`。重新安装 profile 依赖并重启 DSH；修改依赖前先备份 profile 配置。
