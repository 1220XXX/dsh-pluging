# AGENTS.md — DocGit 仓库开发约定

本文件面向参与 DocGit 开发的全部 AI 编程助手（包括 Codex、Antigravity / Gemini / GPT 等）。动手修改代码或文档前，请先遵守以下约定。

## 1. 项目定位与技术硬约束

- **项目目标**：基于 DeepSeek Harness (`0.2.2-rc.5`) 的 Word (`.docx`) 多版本智能合并原生插件。
- **固定路线**：纯 TypeScript + 面向对象 + Cordis 原生插件 + 本地 HTTP 服务与 Web 仲裁页 + JSON 持久化。
- **明确禁止**：不引入 MCP Server，不引入 Python 后端。
- **第一版范围**：聚焦普通正文段落的新增、删除和修改；复杂表格、图片、公式与 Word 修订记录的冲突合并暂不纳入。

## 2. 环境与验收命令

- **Node / npm 版本**：以 `.nvmrc`（`24.24.0`）和 `package.json`（`npm@11.21.3`）为准。
- **依赖管理**：仓库内统一使用 **npm**（`npm ci`、`npm install`、`npm install -D`），变更依赖时连同 `package-lock.json` 一并提交。
- **提交前必跑检查**：
  ```sh
  npm run typecheck
  npm run build
  npm test
  ```
- **ESM 相对导入规范**：仓库启用 `"type": "module"` 与 `"module": "NodeNext"`，TypeScript 内部相对导入须统一使用 `.js` 后缀（例如 `import { DocGitError } from '../shared/index.js'`）。

## 3. 目录归属与修改红线

| 成员 | 个人分支 | 负责目录 | 约束 |
| --- | --- | --- | --- |
| `sqa` | `feat/document-engine` | `src/engine/`、`docs/sqa/` | 负责 DOCX 解析、段落对齐、差异冲突检测与保留格式导出 |
| `xht` | `feat/harness-integration` | `src/plugin/`、`src/web/`、`docs/xht/` | 负责 Cordis 插件接入、语义分析编排、本地 HTTP 与 Web 仲裁页 |
| 双方共同 | 经 PR 合入 `main` | `src/shared/`、`docs/public/`、`tests/`、`examples/`、根配置 | 修改公共接口或根配置前须先沟通确认，并在 PR 中说明影响 |

- **严禁越界修改对方负责目录**；需要对方调整接口或行为时，先通过文档/PR 讨论，不擅自改动对方代码。
- **不直接向 `main` 推送**：在各自个人分支完成改动后，向 `main` 提交 Pull Request，由另一位同学审阅后合并。

## 4. 任务启动必读文档

开始任何任务前，请按角色阅读以下文档：

- **公共文档入口**：`docs/public/文档说明.md`（重点查看 `需求说明.md`、`总体架构.md`、`技术栈说明.md`、`合作说明.md`、`接口说明.md`）。
- **`sqa` 模块**：`docs/sqa/功能设计.md`。
- **`xht` 模块**：`docs/xht/功能设计.md`、`docs/xht/开发与核实工作流.md`（接口以 `docs/public/接口说明.md` 与 `src/shared/` 为唯一真源）。

## 5. 核实与留痕要求

- 涉及 DeepSeek Harness / Cordis API 或第三方库用法时，必须对照本地已安装的真实类型声明或源码核实，严禁凭空猜测字段名或方法签名。
- 课程要求记录对 AI 建议的检查与修正；发现设计或代码偏差并修正时，及时登记到对应记录文档中。
