# DocGit

DocGit 是一个用于合并多份 Word 修改稿的 DeepSeek Harness 原生插件。它以同一份原稿为基准，自动合并互不冲突的修改，把需要取舍的段落交给用户，最后输出 Word 终稿和 Markdown 变更溯源报告。

**当前进度**　插件已默认接入真实 `DocumentEngine`。本地联调已覆盖真实 DOCX 比较、HTTP 仲裁、无冲突导出、无 AI 仲裁和重启后改选再导出。可用[三份项目计划样例](examples/README.md)复现，分工和交付进度见[开发计划](docs/public/功能开发计划.md)。

## 核心功能

- 扫描目录中的 `.docx`，推断原稿和作者，过滤 Word 锁文件及文件名含 `merged` 的合并输出。
- 对齐普通正文段落，识别新增、删除和改写，记录每个候选的来源。无冲突时可直接导出。
- 由 DSH 对话中的 DeepSeek 分析冲突，区分内容互补、实质矛盾和措辞差异。事实或数值冲突留给用户决定。
- 在本地仲裁页查看上下文和逐字差异，可保留原稿、采纳候选、接受建议、删段或手动编辑。草稿自动保存，支持预览和重开。
- 基于原稿导出新文件，保留未修改段落的格式及原稿表格。报告记录来源、修改前后内容、建议和最终裁决。

第一版仅比较普通正文。表格内部、图片、公式和 Word 修订记录的差异暂不参与合并。改写含多种文字样式的段落后，请根据导出告警复核局部格式。

## 安装与启动

在仓库根目录使用 Node.js 24.24.0 和 npm 11.21.3。使用 nvm 时首次执行 `nvm install`，之后执行 `nvm use`。如果当前 Node 环境尚未安装 DeepSeek Harness，可安装与本项目联调的版本。

```sh
npm install -g @deepseek-ai/dsh@0.2.2-rc.5
dsh --version
```

以下两种启动方式任选一种。首次使用自然语言对话前，请在 DSH 中配置可用的 DeepSeek 模型和凭据。

### 开发联调

```sh
npm ci && npm run build && dsh web --patch ./cordis.patch.yml
```

本次启动从 `dist/plugin/index.js` 加载插件。修改 TypeScript 后重新构建并重启。打开 DSH 提示的 Web 地址，将会话工作区设为仓库根目录即可体验样例。

### 安装到本机 Web 配置

在插件仓库根目录先构建，再将本地插件加入 DSH 的 `web` profile。

```sh
npm ci
npm run build
dsh plugin --profile web add .
dsh web
```

安装后可在存放 Word 文件的目录运行 `dsh web`，无需再叠加同一个 patch。在输入框键入 `/`，若候选菜单中出现 `docgit`，即表示插件已加载。要查看 `/docgit list` 的结果卡片，请在已有对话（非空白新会话）中执行该命令。

## 在 DSH 中合并文档

在仓库根目录的会话中发送以下请求。示例指定了单独的输出目录，方便保留原始样例。

> 扫描 examples 目录，以项目计划_原稿.docx 为原稿，对比张三和李四的版本。把输出路径设为 .docgit/demo/merged.docx。逐条分析冲突并保存建议，预算金额由我决定。请把本地仲裁链接发给我。

| 想做的事 | DSH 调用的工具 |
| --- | --- |
| 扫描文件，确认原稿与作者 | `docgit_scan_files` |
| 比较各版本，得到任务编号、统计、冲突和上下文 | `docgit_compare` |
| 保存或局部更新模型的分析和建议，获取本地链接 | `docgit_save_suggestions` |
| 重新打开仲裁页，或跳过 AI 分析直接仲裁 | `docgit_open_arbitration` |
| 查询任务进度、未决数和导出结果 | `docgit_status` |
| 无冲突或全部裁决完成后导出 Word 和报告 | `docgit_export` |

打开 `http://127.0.0.1:<端口>/jobs/<jobId>`，逐条选择方案。批量采纳仅处理有建议文本的未决互补和措辞项，跳过实质矛盾。用「合并总览预览」核对后，点击「确认合并并导出 Word」，或回到对话中说“查看刚才任务的进度，如果已全部裁决就导出并告诉我两个文件的路径”。

未指定输出路径时，终稿和报告默认写到原稿旁的 `merged.docx` 和 `merged.report.md`。同名文件已存在时自动递增编号，例如 `merged_2.docx` 和 `merged_2.report.md`。请保留原稿，导出时引擎会校验原稿是否变化。

### 重开与离线仲裁

任务及裁决保存在当前工作区的 `.docgit/jobs/<jobId>.json`。保持 DSH 运行才能访问本地仲裁页。重启后回到同一工作区，用以下命令获取新链接，已有任务无需模型在线即可继续仲裁。

- `/docgit list` 列出任务编号、状态、裁决进度及导出路径。
- `/docgit open <jobId>` 打开指定任务。将 `<jobId>` 替换为列表中的实际编号，即使尚无 AI 建议也可手动裁决。

> DeepSeek Harness 0.2.2-rc.5 Web 端在空白新会话的欢迎页不显示命令结果卡片，请在已发送过至少一条普通消息的会话或任意历史会话中使用 `/docgit list` 和 `/docgit open <jobId>`。

## 界面与演示效果

### 1. DSH 对话驱动工具链与语义分析

![DSH 对话驱动 DocGit 工具链](docs/images/01-dsh-tool-workflow.png)

### 2. 内容互补融合与一键采纳（3 人协同论文样例）

![内容互补语义融合与一键采纳亮起](docs/images/02-arbitration-complementary.png)

### 3. 实质矛盾防呆机制（预算数值冲突）

![实质矛盾冲突仲裁与安全防呆](docs/images/03-arbitration-contradictory.png)

### 4. 合并总览预览、导出弹窗与真实 Word / 报告核验

![合并总览预览与导出成功弹窗](docs/images/04-export-modal.png)

![真实导出 Word 终稿与变更溯源报告](docs/images/05-merged-docx-report.png)

## 架构与分工

| 模块 | 负责人 | 职责 |
| --- | --- | --- |
| Word 文档处理引擎 | sqa | 解析 DOCX、对齐段落、计算差异、检测结构性冲突，合并并导出文档 |
| Harness 插件与交互 | xht | 接入原生插件、注册工具、调用 DeepSeek、提供本地 HTTP 服务和仲裁页面 |
| 公共模块与接口 | 双方 | 维护比较结果、仲裁决定和错误码等公共定义 |

## 技术路线

项目使用 TypeScript 和面向对象设计，通过 Cordis 原生插件接入 DeepSeek Harness 0.2.2-rc.5。引擎用 JSZip 打开 DOCX 文件，用 fast-xml-parser 读取正文。插件通过本地 HTTP 服务连接 Web 页面，将任务状态和修改记录保存为 JSON。

## 本地验证

首次拉取项目或锁文件更新后，执行以下命令核对版本、安装依赖，并运行类型检查、构建和测试。

```sh
node --version
npm --version
npm ci
npm run typecheck
npm run build
npm test
```

类型检查覆盖 `src/` 和 `tests/` 中的 TypeScript 文件。集成测试在临时工作区运行真实引擎，并监听本机随机端口。测试使用预设建议，无需模型凭据。依赖变更方式见[技术栈说明](docs/public/技术栈说明.md)。

## 项目目录

```text
dsh-pluging/
├── README.md
├── .gitignore
├── .nvmrc
├── package.json
├── package-lock.json
├── tsconfig.json
├── src/
│   ├── env.d.ts   Node.js 类型声明入口
│   ├── engine/    文档处理引擎
│   ├── plugin/    Harness 插件与本地服务
│   ├── web/       Web 仲裁界面
│   └── shared/    双方共用的模块
├── tests/
│   ├── engine/       文档引擎测试
│   ├── plugin/       插件、任务管理与 HTTP 测试
│   ├── shared/       公共接口测试
│   └── integration/  从插件入口到真实 Word 终稿与报告的端到端测试
├── examples/         项目计划原稿、两份修改版与演示步骤
└── docs/
    ├── sqa/       引擎设计
    ├── xht/       插件与交互设计
    └── public/    共同维护的项目文档
```

## 项目文档

从[文档索引](docs/public/文档说明.md)进入全部文档。了解第一版范围可先读[需求说明](docs/public/需求说明.md)。开始协作前，请阅读[合作说明](docs/public/合作说明.md)，再按分工查看[引擎设计](docs/sqa/功能设计.md)或[插件与交互设计](docs/xht/功能设计.md)。
