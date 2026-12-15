# DocGit

DocGit 是一个两人课程项目，目标是做一个可安装到 DeepSeek Harness 的第三方原生插件，让同学们像合并 Git 分支一样合并 Word 文档。

小组成员经常从同一份初稿出发，各自交回一份修改版。逐份复制容易漏掉改动，也很难分清同一段话是谁改的。DocGit 计划以初稿为基准，自动合并互不冲突的修改，把需要取舍的段落交给用户。

**当前进度**　[公共接口 v1.0](docs/public/接口说明.md) 和插件基础配置已合入 `main`。双方已进入并行开发阶段。[F01 Word 文档解析](docs/sqa/F01_Word文档解析.md)已在本地通过测试，其他功能进度见[开发计划](docs/public/功能开发计划.md)。

## 计划中的功能

- 对比原稿与多份 DOCX 修改版，识别普通正文段落的新增、删除和修改，记录修改来源。
- 自动合并兼容修改，标出不同版本间的冲突。
- 使用 DeepSeek 分析冲突段落的语义，给出融合建议。
- 在本地 Web 页面逐条处理冲突，可选用候选方案、保留原文、接受 AI 建议、删除段落或手动编辑。
- 按仲裁结果导出合并版 Word 文档，尽可能保留原有格式。

## 架构与分工

| 模块 | 负责人 | 职责 |
| --- | --- | --- |
| Word 文档处理引擎 | sqa | 解析 DOCX、对齐段落、计算差异、检测结构性冲突，合并并导出文档 |
| Harness 插件与交互 | xht | 接入原生插件、注册工具、调用 DeepSeek、提供本地 HTTP 服务和仲裁页面 |
| 公共模块与接口 | 双方 | 维护比较结果、仲裁决定和错误码等公共定义 |

插件将原稿和修改版交给引擎比较。没有冲突时可直接导出。有冲突时，插件展示候选方案和 DeepSeek 的建议，等用户逐条确认后再交给引擎导出。

## 技术路线

项目使用 TypeScript 和面向对象设计，通过 Cordis 原生插件接入 DeepSeek Harness 0.2.2-rc.5。引擎用 JSZip 打开 DOCX 文件，用 fast-xml-parser 读取正文。插件通过本地 HTTP 服务连接 Web 页面，将任务状态和修改记录保存为 JSON。

## 开发环境

双方使用 Node.js 24.24.0 和 npm 11.21.3。在仓库根目录操作。使用 nvm 的同学首次运行 `nvm install`，以后打开新终端时运行 `nvm use`，它会读取 `.nvmrc`。也可以直接安装对应版本的 Node.js。

首次拉取项目或锁文件更新后，执行以下命令核对版本、安装依赖，并运行类型检查、构建和测试。

```sh
node --version
npm --version
npm ci
npm run typecheck
npm run build
npm test
```

类型检查覆盖 `src/` 和 `tests/` 中的 TypeScript 文件。依赖变更方式见[技术栈说明](docs/public/技术栈说明.md)。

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
├── tests/         公共模块和文档引擎测试
├── examples/      后续演示及测试文件
└── docs/
    ├── sqa/       引擎设计
    ├── xht/       插件与交互设计
    └── public/    共同维护的项目文档
```

## 项目文档

从[文档索引](docs/public/文档说明.md)进入全部文档。了解第一版范围可先读[需求说明](docs/public/需求说明.md)。开始协作前，请阅读[合作说明](docs/public/合作说明.md)，再按分工查看[引擎设计](docs/sqa/功能设计.md)或[插件与交互设计](docs/xht/功能设计.md)。
