# DocGit

DocGit 是一个两人课程项目，目标是做一个可安装到 DeepSeek Harness 的第三方原生插件，让同学们像合并 Git 分支一样合并 Word 文档。

小组成员经常从同一份初稿出发，各自交回一份修改版。逐份复制容易漏掉改动，也很难分清同一段话是谁改的。DocGit 计划以初稿为基准，自动合并互不冲突的修改，把需要取舍的段落交给用户。

**当前进度**：已完成文档设计、公共接口契约（`src/shared/`）与 DSH 插件工程底座配置，待审阅合并后进入双人并行业务开发。

## 计划中的功能

- 对比原稿与多份 DOCX 修改版，识别普通正文段落的新增、删除和修改，记录修改来源。
- 自动合并兼容修改，标出不同版本间的冲突。
- 使用 DeepSeek 分析冲突段落的语义，给出融合建议。
- 在本地 Web 页面查看冲突，选择某个修改版、保留原文或接受 AI 建议。
- 按仲裁结果导出合并版 Word 文档，尽可能保留原有格式。

## 架构与分工

| 模块 | 负责人 | 职责 |
| --- | --- | --- |
| Word 文档处理引擎 | sqa | 解析 DOCX、对齐段落、计算差异、检测结构性冲突，合并并导出文档 |
| Harness 插件与交互 | xht | 接入原生插件、注册工具、调用 DeepSeek、提供本地 HTTP 服务和仲裁页面 |
| 公共模块与接口 | 双方 | 一起确定模块如何交换比较结果和仲裁决定 |

插件将原稿和修改版交给引擎比较。对于冲突段落，插件取得 DeepSeek 的建议并展示给用户，再将用户的决定交回引擎完成导出。

## 技术路线

使用 TypeScript，按职责分模块并采用面向对象设计。目标宿主为 DeepSeek Harness 0.2.2-rc.5，采用 Cordis 原生插件机制。本地 HTTP 服务连接 Web 页面，必要的任务状态和修改记录保存为 JSON。DOCX 处理优先考虑 JSZip 和 fast-xml-parser，具体依赖待讨论。

## 开发环境

双方使用 Node.js 24.24.0 和 npm 11.21.3。在仓库根目录操作。使用 nvm 的同学首次运行 `nvm install`，以后打开新终端时运行 `nvm use`，它会读取 `.nvmrc`。也可以直接安装对应版本的 Node.js。

首次拉取项目或锁文件更新后，执行以下命令安装依赖并检查类型。

```sh
node --version
npm --version
npm ci
npm run typecheck
npm run build
npm test
```

当前类型检查覆盖环境声明，后续会自动检查 `src/` 和 `tests/` 中的 TypeScript 文件。插件联调时使用 DeepSeek Harness 0.2.2-rc.5。依赖变更方式见[技术栈说明](docs/public/技术栈说明.md)。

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
├── tests/         后续测试代码
├── examples/      后续演示及测试文件
└── docs/
    ├── sqa/       引擎设计
    ├── xht/       插件与交互设计
    └── public/    共同维护的项目文档
```

## 项目文档

从[文档索引](docs/public/文档说明.md)进入全部文档。了解第一版要做什么，可先读[需求说明](docs/public/需求说明.md)；开始协作前，请阅读[合作说明](docs/public/合作说明.md)及自己负责的设计文档：[引擎设计](docs/sqa/功能设计.md)或[插件与交互设计](docs/xht/功能设计.md)。
