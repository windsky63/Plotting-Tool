# Docker 部署

支持 Windows Docker Desktop（Linux 容器模式）及安装 Docker Engine / Compose 的 Linux 服务器。在仓库根目录执行以下命令。

## 首次启动

1. 复制配置：PowerShell 使用 `Copy-Item docker.env.example .env`，Linux 使用 `cp docker.env.example .env`。
2. 编辑 `.env`，填写 `ERP_SSO_SECRET`（可用 `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` 生成）。如接入现有 ERP，填写与 ERP 一致的签名密钥。
3. 启动：

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 web
```

访问 `http://localhost:3005`，其他电脑访问 `http://服务器IP:3005`。原有 Windows 服务若占用 3005，可在 `.env` 中设置 `WEB_PORT=3006`。前端代理随当前访问端口工作。

构建需要联网下载 Node/Python 基础镜像、npm 依赖及 PyMuPDF。前端采用 Node 22 构建，运行镜像包含 PDF 分页缓存和导出优化所需的 Python/PyMuPDF。Electron 安装包仍使用原有流程。

## 服务范围与外部依赖

- `web`：React 静态页面、原有 Node API/代理、PDF 分页缓存和导出优化。
- 云端草稿继续由原 8766 后端处理；已移除当前前端未使用的 8789 遗留自动保存服务。
- OCR、MinerU、焊点 AI、帮助助手：连接已有服务，修改 `.env` 中各 `*_TARGET_HOST` / `*_TARGET_PORT`。HOST 填主机名或 IP，不包含 `http://` 和路径。

默认外部地址 `host.docker.internal` 指向 Docker 宿主机，Compose 也为 Linux 配置了 host-gateway 映射。服务之间通过 Compose 服务名连接，参考 [Docker 网络文档](https://docs.docker.com/compose/how-tos/networking/)。外部服务需监听容器可以访问的网卡，并放行相应防火墙端口；只监听 127.0.0.1 的宿主机服务无法通过该地址访问。

现有配置将原 8766 后端作为外部服务接入，不包含其运行镜像。未接入该服务时，云端草稿及其识别接口不可用。PDF 浏览、手工标注、本机草稿与导出不依赖已移除的 8789 服务。

容器使用 `docker/app-config.json`，不会使用桌面版配置中的内网地址和 API Key。OCR/MinerU/焊点 AI 通过当前 Web 服务代理访问。若现有焊点 AI 强制要求 API Key，需要结合其认证方式另行配置，当前示例不携带密钥。氚云集成可通过宿主机环境变量 `H3YUN_ENGINE_CODE`、`H3YUN_ENGINE_SECRET` 注入。

## 数据与升级

命名卷 `luotu_runtime` 保存审计日志、处理日志与 PDF 分页缓存（缓存仍按应用原有规则过期）。云端草稿在原 8766 后端中；浏览器本地数据不在容器卷中。

```sh
# 更新源码后重新构建并启动
docker compose up -d --build
# 停止容器，保留数据卷
docker compose down
```

不要使用 `docker compose down -v`，除非明确要清空数据。原运行数据不会自动导入。云端草稿应按原 8766 后端的实际存储格式和目录备份迁移；已移除的 8789 服务目录不等于当前云端草稿目录。

检查 Web/PDF 优化：`http://localhost:3005/api/pdf-export/optimize/status` 应返回 `available: true`。`/health` 是现有 OCR 健康代理，只有外部 OCR 可用时才成功，因此未作为 Web 容器健康检查。

## 验证范围

本次已验证 Compose 配置和 Node 生产接口测试，并执行前端构建；当前机器 Docker Linux 引擎未运行，镜像构建、容器启动及外部服务联调仍需在引擎启动后验证。

## Web 登录和账号管理

有效的 ERP 跳转链接会自动登录。服务器校验 `access_token` 的签名和时间戳，清除令牌后保留其他链接参数。直接访问或使用过期链接时，已有有效会话的用户可以继续工作，其他用户需要输入独立账号和密码。用户可在“辅助工具”中选择“退出登录”。

登录页开放自助注册。选择“注册账号”，填写账号、密码并确认密码，点击“注册并登录”即可进入原链接。每个来源地址每分钟最多提交 10 次注册请求。通过反向代理访问时，同一代理下的用户共享该限额。

**访问范围**：任何能访问登录页的人都可注册并使用工作区和管理页（含审计统计、发布更新通知）。如仅供内部使用，请在网络入口限制访问范围。自助注册和管理员创建的账号共用同一账号库，重复注册不会覆盖密码。ERP 跳转仍由 ERP 验签。

管理员也可以在仓库根目录执行以下命令创建账号或重置密码。将 `zhangsan` 替换为实际账号，每次按提示输入两遍密码。账号不区分大小写，密码长度为 10 至 256 位。系统不预设账号。

```sh
docker compose exec web node scripts/accounts.js create zhangsan
docker compose exec web node scripts/accounts.js reset zhangsan
```

直接运行 Node 时，在 `pdf_viewer` 目录执行 `node scripts/accounts.js create zhangsan` 或 `node scripts/accounts.js reset zhangsan`。使用生产服务 `npm run serve-prod`，默认读取 `build_prod`。如使用 `npm run build` 的输出，请将环境变量 `STATIC_ROOT` 设为 `build`。开发服务器和 Electron 本地入口不经过此登录服务。

- 升级前确认服务端环境变量 `ERP_SSO_SECRET` 与 ERP 一致。已移除源码中的默认密钥。直接运行 Node 时缺少密钥只允许密码登录，Compose 启动时要求填写密钥。正式环境请使用 HTTPS，反向代理应设置 `X-Forwarded-Proto: https`。
- 账号文件包含随机盐和 scrypt 密码哈希，默认保存到 `runtime/auth`，Docker 使用已有持久卷。请限制该目录的访问权限并备份。密码重置后，原密码会话在下一次请求时失效。
- 会话保存在单个 Node 进程内，服务重启后需重新登录或从 ERP 进入。默认会话期限为 30 天，刷新工作区会续期，可设置 `ERP_SSO_SESSION_TTL_SECONDS` 调整。
