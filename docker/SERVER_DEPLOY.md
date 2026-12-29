# 上传服务器后部署

## 已有服务器更新

本次更新加入登录、开放注册和退出登录，保留 ERP 签名跳转。重启后用户需要重新登录或从 ERP 进入。任何能访问登录页的人都可以注册并进入工作区和管理页，包括查看审计统计及发布更新通知。上线前请核对网络访问范围，并使用 HTTPS。

1. 提醒用户保存工作，备份现有部署目录中的 `.env`、Compose 配置及运行数据。
2. 将压缩包解压到新的目录，把旧部署目录的 `.env` 复制到新目录。不要用 `docker.env.example` 覆盖现有 `.env`。确认 `ERP_SSO_SECRET` 与 ERP 端一致，并核对氚云凭据和外部服务地址。旧版源码内置的签名密钥已移除。如原来使用内置密钥，建议与 ERP 同步更换新密钥。
3. 在新目录执行 `sha256sum -c MANIFEST.sha256`，确认文件完整。
4. 使用与旧部署相同的 Compose 项目名更新，保证继续使用原有数据卷。例如原项目名为 `luotu` 时：

   ```sh
   docker compose -p luotu config --quiet
   docker compose -p luotu up -d --build
   docker compose -p luotu ps
   docker compose -p luotu logs --tail=100 web
   ```

   原项目名可在旧目录运行 `docker compose ls` 核对。若修改过 Compose 文件，合并服务器现有端口、环境变量和卷配置后再启动。
5. 用无痕窗口直接打开网页，确认显示登录页。验证注册、登录、辅助工具中的退出登录，以及从 ERP 跳转免登录。检查 PDF 打开、标注、草稿与导出。账号管理命令详见 [DOCKER.md](../DOCKER.md#web-登录和账号管理)。

不要执行 `docker compose down -v`。回滚时在旧目录使用原项目名重新构建并启动。包内不包含服务器密钥、用户图纸、模型及运行数据，也不更新外部 8766 服务。

## 首次部署

本包类型：网页容器连接已有的外部 8766 后端。仅包含 web 容器，不包含 8766 后端、模型或离线镜像；已移除 8789 遗留服务。云端草稿仍通过 `/api/annotation-drafts/*` 代理到原 8766 后端。部署前在 `.env` 填写可从容器访问的 `OCR_TARGET_HOST` 和 `OCR_TARGET_PORT=8766`，不要把它填成网页容器自己的 localhost。

本包是 Docker 源码构建包，不是离线镜像包。服务器须安装 Docker Engine 和 Docker Compose 插件，并能联网下载镜像、npm 和 Python 依赖。

```sh
unzip luotu-docker-*.zip
cd luotu-docker-*
cp docker.env.example .env
# 使用编辑器填写 ERP_SSO_SECRET，以及已有 OCR/AI 服务的实际 IP
nano .env
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 web
```

`ERP_SSO_SECRET` 可通过 `openssl rand -hex 48` 生成；接入已有 ERP 时，使用与 ERP 相同的密钥。浏览器访问 `http://服务器IP:3005`，服务器防火墙放行该端口。如有冲突，修改 `.env` 中 `WEB_PORT`。

注意：`host.docker.internal` 指的是部署 Docker 的这台服务器，并非原 Windows 工作站。若 OCR、MinerU、AI 和助手仍在原工作站运行，请将各 `*_TARGET_HOST` 改为该工作站可达 IP，并确保监听地址、防火墙和网络路由允许服务器访问。Windows OCR EXE、AI 模型和原业务数据均不在包内。

部署后打开 `/api/pdf-export/optimize/status` 检查 `available: true`，再验证 PDF 打开、标注、草稿恢复、导出及已接入的识别服务。

数据迁移、更新、备份和服务范围详见包内 `DOCKER.md`。停止服务使用 `docker compose down`，保留命名数据卷；不要使用 `down -v`，除非要删除数据。

包内 `MANIFEST.sha256` 列出了部署文件校验值，可在解压目录运行 `sha256sum -c MANIFEST.sha256` 检查。
