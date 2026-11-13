# chx

通过独立分支与 git worktree 管理的 Monorepo 仓库。

- **frontend**：Vue 3 + Vite + TS 前端项目（`workspace/frontend`，分支 `frontend`）
- **backend**：Node/Express 后端项目（`workspace/backend`，分支 `backend`）
- **browser-extension / local-runtime**：浏览器扩展与本地宿主开发中，尚无验证交付包；完整项目列表、未提交分支及接入状态见 [Monorepo 指南](docs/guides/monorepo.md#1-仓库结构)。
- 文档、规范、统一脚本在本分支（`monorepo`）管理；子项目代码由各自分支经 git worktree 挂载到 `workspace/` 下共同开发。

## 初始化

```bash
git clone git@github.com:cherry-xw/chx.git
cd chx
pnpm setup
```

`pnpm setup` 挂载 frontend / backend，并在扩展/本地宿主已有挂载或可取得提交分支时接入，统一安装依赖；不能恢复尚未提交的新项目源码。

> 完整操作方式（拉取、初始化、日常命令、分支开发流程）见 [Monorepo 使用指南](docs/guides/monorepo.md)。

## 常用命令

统一命令格式为 `动作:目标`（`dev`/`build`/`test` 等动作 + `frontend`/`backend` 目标）：

```bash
pnpm dev:frontend    # 前端开发（workspace/frontend）
pnpm dev:backend     # 后端启动（workspace/backend）
pnpm build:frontend  # 前端构建
pnpm test:frontend   # 前端测试
```

## 仓库结构

```
chx/
├── AGENTS.md / docs/               # 规范与文档（monorepo 分支）
├── scripts/setup.mjs               # 一键初始化脚本
├── workspace/                      # git 忽略；子项目 worktree
│   ├── frontend/                   # frontend 分支（前端代码）
│   ├── backend/                    # backend 分支（后端代码）
│   ├── browser-extension/          # 浏览器扩展
│   ├── local-runtime/              # 本地宿主与Windows便携装配
│   └── esp8266/                    # 已有独立工作区
└── pnpm-workspace.yaml             # workspace 声明
```

## 子项目说明

- 前端细节见 `workspace/frontend/README.md`
- 后端细节见 `workspace/backend/README.md`（或该分支文档）
- 扩展与本地运行的逐阶段开发说明见[P-15开发计划及AI操作手册](docs/plan/system-desktop-terminal/local-connection/README.md)。
