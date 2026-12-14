# Monorepo 使用指南

> 角色：指南。面向任务的日常操作方法；项目配置与验证边界以 [AGENTS.md](../../AGENTS.md) 为准。

本仓库是 monorepo：一个仓库（`chx`）下通过 git worktree 挂载独立分支的子项目，共同开发、共同管理。初始化必选 frontend/backend；扩展/本地宿主仅在已有挂载或可取得提交分支时接入，不替unborn工作区创建假提交。

## 1. 仓库结构

```
chx/
├── AGENTS.md / docs/               # 规范与文档（monorepo 分支维护）
├── scripts/setup.mjs               # 一键初始化脚本
├── pnpm-workspace.yaml             # pnpm workspace 声明
├── workspace/                      # git 忽略；由 worktree 挂载，不直接入库
│   ├── frontend/                   # frontend 分支（Vue3 前端）
│   ├── backend/                    # backend 分支（Node/Express 后端）
│   ├── browser-extension/          # 同名分支，浏览器扩展开发中
│   ├── local-runtime/              # 同名分支，本地运行项目开发中
│   └── esp8266/                    # 已有独立工作区
```

| 分支 | 内容及当前接入状态 | 维护位置 |
| --- | --- | --- |
| `monorepo` | 规范文档、workspace 配置、统一脚本 | 仓库根（clone 默认分支） |
| `frontend` | 前端代码；已接入 setup/pnpm workspace | `workspace/frontend/` |
| `backend` | 后端代码；已接入 setup/pnpm workspace | `workspace/backend/` |
| `browser-extension` | 浏览器扩展源码开发中；已接入pnpm和受保护的可选setup，worktree仍unborn，不能从远程恢复 | [workspace/browser-extension/](../../workspace/browser-extension/README.md) |
| `local-runtime` | 本地宿主/托盘/便携装配开发中；已接入pnpm和受保护的可选setup，worktree仍unborn | [workspace/local-runtime/](../../workspace/local-runtime/README.md) |
| `esp8266` | 已有独立工作区，当前 unborn，未接入 setup/pnpm；业务规划见 [IoT 计划](../plan/iot-mqtt/README.md) | `workspace/esp8266/` |

`workspace/` 已被 `.gitignore` 忽略，子项目内容由各自分支管理，通过 `git worktree` 挂载到工作区，可在同一个文件夹下同时编辑。项目状态变化时更新本表，其他入口引用此处。

新增两个项目的职责与逐阶段操作见[P-15开发计划](../plan/system-desktop-terminal/local-connection/README.md)，原始比较见[调研](../plan/system-desktop-terminal/local-connection-research.md)。已有开发源码，不等于发布交付。`unborn` 表示 HEAD 已指向对应分支名，但尚无首次提交，也没有可拉取的正式分支 ref；本任务尚未提交/推送，正式可追溯发布仍阻塞。

当前挂载由 Git 2.53 的 `git worktree add --orphan -b <分支名> workspace/<目录名>` 建立。首次提交及发布获授权后，在对应工作区只收录该项目文件，再推送自己的分支；不要从根仓库批量暂存其他在途工作。新机器不能靠 `pnpm setup` 或 `git pull` 恢复尚未提交/推送的占位文件。已有提交并可取得对应分支后，可用 `git worktree add workspace/<目录名> <分支名>` 手动挂载；自动接入步骤见第7节，当前尚未执行。

## 2. 拉取项目

```bash
# 拉取仓库（默认检出 monorepo 分支）
git clone git@github.com:cherry-xw/chx.git
cd chx
```

## 3. 初始化项目（一键）

```bash
pnpm setup
```

该命令会：
1. 用 `git worktree` 把 `frontend`、`backend` 分支挂载到 `workspace/` 下（已挂载则跳过）
2. 已挂载的扩展/本地宿主也参与workspace；若尚未挂载，仅当本地或origin同名分支存在有效提交时挂载，否则明确提示跳过，不创建空分支
3. 统一安装全部已挂载项目依赖（pnpm workspace）；当前新项目提交/推送缺失不能由setup补救

> 需要 pnpm 9+：`npm i -g pnpm@9`。脚本幂等，重复执行安全。

## 4. 日常开发命令（仓库根执行）

命令统一为 `动作:目标` 命名：`dev`/`build`/`test`/`lint`/`format` 等动作 + `frontend`/`backend` 目标，全部在仓库根执行。

| 命令 | 作用 | 实际执行位置 |
| --- | --- | --- |
| `pnpm dev:frontend` | 启动前端开发服务器 | `workspace/frontend` |
| `pnpm dev:backend` | 启动后端服务（nodemon） | `workspace/backend` |
| `pnpm build:frontend` | 前端类型检查 + 生产构建 | `workspace/frontend` |
| `pnpm build:backend` | 后端生产发布包构建（生成 `dist/`） | `workspace/backend` |
| `pnpm type-check:frontend` | 前端类型检查（vue-tsc） | `workspace/frontend` |
| `pnpm test:frontend` | 前端回归测试 | `workspace/frontend`（`test:entrance`） |
| `pnpm build:desktop-core` | 导出共享核心；拒绝dirty正式来源 | `workspace/backend` |
| `pnpm build:browser-extension` / `pnpm type-check:browser-extension` | 扩展构建/类型检查；构建需要真实公开配置 | `workspace/browser-extension` |
| `pnpm build:local-runtime` | 装配宿主源码与已导出核心；不安装依赖、不启动服务 | `workspace/local-runtime` |
| `pnpm package:local-runtime:win -- <输入参数>` | Windows离线工具链/已准备Node和依赖装配 | [发布说明](../../workspace/local-runtime/release/README.md) |
| `pnpm test:browser-extension` / `pnpm test:local-runtime` | 受内存/并发限制的子项目测试；不等同平台验收 | 对应子项目 |
| `pnpm lint:frontend` / `pnpm format:frontend` | ESLint / Prettier | `workspace/frontend` |
| `pnpm preview:frontend` | 预览生产构建 | `workspace/frontend` |
| `pnpm deploy:frontend` / `pnpm deploy:backend` | 自动递增各自 `package.json` 的 patch 版本号后，前端构建并 rsync 部署 / 后端构建并 rsync 推送至 `/var/www/chery-backend/` | `workspace/frontend` / `workspace/backend` |

### 子项目内单独操作

前端 / 后端也可以直接进入子目录操作：

```bash
cd workspace/frontend
npm run dev        # 前端开发
npm run build      # 前端构建
npm run test:entrance  # 前端测试
npm run lint       # ESLint
npm run format     # Prettier

cd workspace/backend
npm run serve      # 启动后端（nodemon ./bin/www）
npm run build      # 构建后端生产包到 dist/
npm run deploy     # 构建并 rsync 推送 dist/ 到服务器（/var/www/chery-backend/）
npm run dispose    # 在服务器端通过本地 pm2 启动并开启代码监听（ecosystem.config.js）
```

### 后端构建、推送与服务端自动重启

后端构建与推送由 [`workspace/backend/scripts/build.js`](../../workspace/backend/scripts/build.js)、[`workspace/backend/scripts/deploy.js`](../../workspace/backend/scripts/deploy.js) 与 [`workspace/backend/ecosystem.config.js`](../../workspace/backend/ecosystem.config.js) 配合完成：

1. **本地构建与推送（`pnpm deploy:backend`）**：
   - 读取 `workspace/backend/.env` 中的 `DEPLOY_HOST`、`DEPLOY_USER`、`DEPLOY_PORT`、`DEPLOY_REMOTE_DIR`（默认约定为 `/var/www/chery-backend/`），并校验目标为公网地址。
   - 自动递增 `workspace/backend/package.json` 的末位修订号（patch：`X.Y.Z` → `X.Y.(Z+1)`；前端 `pnpm deploy:frontend` 同理在构建前自动递增 `workspace/frontend/package.json` 的末位修订号并注入 `__APP_VERSION__`）。
   - 调用`build.js`将运行时代码（含认证中间件和独立`desktop/`）、环境模板、生产版`package.json`、从根锁导出的生产`pnpm-lock.yaml`及桌面许可通知输出到`workspace/backend/dist/`；具体复制边界见`RUNTIME_DIRS`/`RUNTIME_FILES`，manifest由`buildProductionPackageJson`生成（含`pm2`，不含`nodemon`）。运行基线及两进程配置见[桌面部署指南](../desktop/deployment.md)。
   - 通过 `rsync -az --delete` 将 `dist/` 同步至 `/var/www/chery-backend/`，同时通过 `--exclude` 保护服务端的 `.env`、`data/`、`*.db*` 与 `node_modules/`。
    - 推送完成后自动发起请求轮询核验 `https://${host}/api/version`（默认最多尝试 6 次，等待服务端 PM2 重载完毕），确认线上版本号与本地递增后的 `package.json` `version` 一致后完成部署闭环。
2. **服务端首次启动与监听自启**：
   ```bash
   cd /var/www/chery-backend/
    pnpm install --prod --frozen-lockfile
   cp -n .env.example .env
   npm run dispose        # 等价于 pm2 startOrRestart ecosystem.config.js
   ```
   - `ecosystem.config.js` 默认开启 `watch`（监听 `bin`、`db`、`middleware`、`routes`、`utils`、`app.js`、`config.js`、`package.json`，`watch_delay: 2000`），并忽略 `data/`、`*.db*`、`node_modules/`、`.env`。
    - 服务端首次启动后（`watching: enabled`），后续本地执行 `pnpm deploy:backend` 推送更新，服务端 PM2 会在同步完成后自动重启为最新服务；日常可使用 `npx pm2 status`、`npx pm2 logs chery` 查看状态与日志。
     - 此自动重载只针对站点进程，不包含独立桌面服务；桌面首次配置、依赖安装及后续显式重启遵守[实际发布与后续更新](../desktop/deployment.md#11-实际发布与后续更新)。不要因为`/api/version`校验通过就认为桌面已重载。

## 5. 各分支开发流程

各分支内容在同一个工作目录体系下，但 git 操作要在**对应分支的工作区**内进行：

```bash
# 前端改动（在 workspace/frontend 内操作，分支是 frontend）
cd workspace/frontend
git add -A && git commit -m "feat: ..."
git push

# 后端改动（在 workspace/backend 内操作，分支是 backend）
cd workspace/backend
git add -A && git commit -m "feat: ..."
git push

# 规范/文档/配置改动（在仓库根操作，分支是 monorepo）
cd ../..
git add -A && git commit -m "docs: ..."
git push
```

> 不要跨目录提交:每个 worktree 只认自己分支的文件,在根目录提交 `workspace/` 里的改动不会生效(已被忽略)。

## 6. 更新其他分支

已提交且配置上游的项目由各自 worktree 检出，更新时：

```bash
# 在对应子项目目录内拉取该分支的最新代码
cd workspace/frontend
git pull

cd workspace/backend
git pull
```

## 7. 常见问题

### 重新初始化/挂载失败的 worktree

```bash
# 查看当前 worktree 列表
git worktree list

# 移除某个子项目 worktree（不影响代码，分支仍存在）
git worktree remove workspace/frontend

# 删除分支（如需）
git branch -D frontend
```

### 修改 monorepo 配置（如新增子项目）

1. 编辑 `pnpm-workspace.yaml`,添加新目录
2. 编辑 `scripts/setup.mjs` 的 `SUB_PROJECTS`,配置分支与目录
3. 在仓库根提交并推送 monorepo 分支
