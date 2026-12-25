# 生产部署与恢复

题小搭已进入正式生产，部署须保留现有数据库、队列和附件。项目使用公开仓库、服务器构建和 Docker Compose；`main` 是唯一长期保留分支，任务通过 PR 合入 `main`。推送到 `main` 和 PR 会运行 CI；网页答题端、管理端与后端分别在 Actions 的 **Deploy web**、**Deploy admin**、**Deploy backend → Run workflow** 手动选择 `check`、`deploy` 或 `rollback`。`check` 验证 Tailscale、受限 SSH、节点角色和组件并查询发布状态；`deploy` 自动完成验证、构建、发布和健康检查。部署工作流仅接受 `main`。

后端工作流部署到后端所有者的服务器；管理端和网页答题端两个工作流部署到前端所有者的服务器（同一节点角色 `frontend`），各自连接所属 Tailnet。三个入口独立触发、独立构建镜像、独立记录版本和回滚，可以并行运行。前端节点内通过组件参数区分发布单元：`web` 组件管理 Compose 服务 `web`（学生网页答题端），`admin` 组件管理 Compose 服务 `admin`（管理端），两者的状态目录、互斥锁、systemd 发布单元、镜像标签和回滚记录完全隔离。

Actions 完成完整测试后，经 Tailscale 和受限 SSH 提交固定源码 SHA 与操作标识。服务器从 GitHub 官方源码下载入口获取该 SHA 的仓库归档，校验提交标识和归档路径，在资源受限的构建环境中打包应用，再生成本地镜像并执行发布。Actions 每十秒查询状态和新增日志，核对本次操作标识及运行版本后返回结果。

后端镜像按 [Spring Boot 分层布局](https://docs.spring.io/spring-boot/3.5/reference/packaging/container-images/dockerfiles.html) 分开保存依赖和应用代码，依赖未变化时可复用对应镜像层。CI 使用已验证的 JAR 构建实际镜像，在独立 PostgreSQL、RabbitMQ 和 Redis 上验证重复初始化与应用就绪；运行入口仍为 `/app/app.jar`，API、worker、monitor 和运维命令共用该镜像。

## 运行结构

主机 Nginx 为 `qanda.zhoust.cn` 提供 HTTPS：根路径 `/` 转发到 `127.0.0.1:18083` 的学生网页答题端（`web` 容器，内置 `apps/web/dist`），`/admin/`（`/admin` 301 到 `/admin/`）转发到 `127.0.0.1:18084/` 的管理端（`admin` 容器，内置 `apps/admin/dist` 并剥掉 `/admin` 前缀）。小程序直接请求后端 `qanda.api.zhoust.cn`，API 前缀为 `/api/v1`。API、worker、monitor 分开运行；两个前端镜像各自提供页面及同源 API 代理，再通过 HTTPS 访问后端，其中学生端容器同时承载 `/mcp`、`/.well-known/oauth-*` 与 `/bank-agent/` 的转发（管理端业务 API 和监控 SSE 请求路径为根路径 `/api/v1/...`，经 `18083` 的代理规则转发，不依赖管理端页面容器在线）。OAuth 元数据公布的授权入口保持为 `https://qanda.zhoust.cn/agent-authorize`，主机 Nginx 将其 302 重定向到 `/admin/agent-authorize` 并保留全部查询参数，因此 MCP 服务与后端无需为子路径迁移改动。PostgreSQL、RabbitMQ、Redis 和 Prometheus 独立运行，普通发布只更新对应应用服务。

运行目录为 `/srv/qanda`，生产配置为该目录内权限 `600` 的 `production.env`，字段见 `deploy/production.env.example`。数据库、队列、附件、指标分别保存在固定的 `qanda-production-*` Docker 卷中。部署不清理镜像或持久卷。

当前资源限制面向小规模起步：API 堆 256 MiB、worker 堆 192 MiB、monitor 堆 128 MiB；容器分别限制为 448、384、384 MiB，保留 JVM 本地内存空间。Redis 容器上限 192 MiB，缓存数据上限 96 MiB，采用 LFU 淘汰并关闭持久化。后端全套容器上限合计约 2.3 GiB；实际容量须依据内存、GC、延迟和同步积压测量。首次部署要求至少 1.5 GiB 可用内存、3 GiB 可用磁盘。

普通业务请求按来源 IP 限流：同一来源每 60 秒最多 60000 次，账号读写不设固定配额。`BACKEND_REQUEST_LIMITS_ENABLED` 默认 `true`，控制该来源 IP 保护。隔离容量测试可临时设为 `false`；认证、权限、验证码发送间隔和登录失败保护继续生效，测试结束后恢复原配置。

每个后端进程默认同时执行最多 32 个业务 HTTP 请求，由 `BACKEND_MAX_CONCURRENT_REQUESTS` 配置为正整数；`BACKEND_REQUEST_QUEUE_CAPACITY` 默认 64，`BACKEND_REQUEST_QUEUE_WAIT_MS` 默认 100 毫秒，允许范围为 0–1000 毫秒。等待人数或时限超出后返回 `503 SERVER_BUSY` 和 `Retry-After: 1`，客户端保留草稿并沿用幂等键重试；健康及管理探针保持独立。入口准入在身份及业务事务前完成，处理数、等待人数、等待耗时和拒绝数量分别提供指标。来源 IP 超额直接返回 429，普通业务与身份失败继续写入审计。

`BACKEND_CONTENT_CACHE_ENABLED` 在安装模板中为 `true`。题库题量及不可变题目修订使用 Redis；权限、会话、个人进度和练习记录实时读取 PostgreSQL。Redis 只连接 Docker 数据内网，需要独立随机密码，不发布主机端口。缓存连接或命令超时后回源，并短暂绕过缓存；其可用性不参与业务就绪判定。

## 首次安装

1. 核对主服务器的 Tailscale 身份、已有服务、端口和 Docker 网络；`172.29.71.0/24` 需未被占用。
2. 将仓库部署文件复制到服务器后，以管理员在交互式终端运行 `sudo bash deploy/install.sh`。后端首次完整安装会提示录入官方微信、内容审核公网 HTTPS 地址、与微信控制台一致的回调 Token／EncodingAESKey，以及腾讯云 SES 参数，并为数据库、队列、缓存、身份、邮件及命令摘要生成独立随机密钥，自动创建 `/srv/qanda/production.env`（`root:root`、权限 `600`）。启用腾讯云 SES 实际发信前须在提示中明确确认。已有配置必须具备当前模板中的全部字段；发现已有数据库或队列数据卷但配置文件缺失时，安装会停止并要求先恢复原配置。
3. 安装器继续建立基础服务、部署账号和每日备份计时器。`--control-only` 仅安装运维入口和网络，不创建应用环境配置。
4. DNS 指向已核验的主机入口。先提供 HTTP ACME 验证位置，申请证书，再安装 `deploy/nginx-site.conf`。执行 `nginx -t`、平滑 reload 和证书续期检查。
5. 配置下节的 GitHub/Tailscale 身份，手动运行第一次部署。全新数据库由 `schema-init` 直接加载当前结构和监控权限。已有数据库先对照已发布版本 `09715715` 的列名、类型和可空性检查基线。识别到可升级的结构后，按批回填题目 ID，检查历史练习、反馈和监控依赖的结构，并在 `schema_migration` 登记已完成步骤。单批提交后可以断点续跑。基线列差异会写入升级日志，此时原服务继续提供访问。升级时，初始安全策略的管理员密码最短长度由 12 位降至 8 位。已保存过的安全策略沿用原值，已有管理员可继续使用原密码和有效会话。
6. 全新安装时，在管理员交互终端中，使用当前 `BACKEND_IMAGE`、`WEB_IMAGE`、`REVISION` 调用应用 Compose 的 `run --rm -it api bootstrap` 创建首管。凭据只保存在密码管理器或仓库外私有文件中。
7. 小程序扩展配置 `apiBaseUrl` 设为 `https://qanda.api.zhoust.cn/api/v1`，通过官方 npm 构建同步运行配置，并在微信后台配置相应网络能力的合法域名 `https://qanda.api.zhoust.cn`。微信上传、审核和发布独立执行。

启用 Markdown 文档前，先用新版本运行 `schema-init`。已有数据库会执行 `005-markdown-document`，扩展题型与已读状态约束，并给历史练习的文档数填入 0。

主机无法访问 Docker Hub 时，可临时设置仓库变量 `QANDA_PREPARE_INFRA=true`，手动部署的验证产物会额外包含官方 Linux/amd64 基础镜像归档。管理员下载该次 artifact，核对 SHA-256 后，通过 Tailscale SSH 将归档传给主机的 `sudo docker load`，再继续安装。完成后删除此变量，避免后续发布重复生成大归档。此步骤使用管理员已有的 SSH 权限，不增加 CI 账号的 Docker 权限。

Actions runner 使用 GitHub 托管环境。服务器上的 Compose、脚本和配置均由 root 管理。`qanda-deploy` 负责发布、回滚和发布状态；`qanda-debug` 负责题小搭应用容器的状态、日志、Shell 和重启，权限通过受限入口校验。

分包配置可以先单独验证运维连接：安装对应的 `node.json` 和 `node.env` 后运行 `sudo bash deploy/install.sh --control-only`。此模式安装运维入口并准备网络，保留正在运行的应用、基础服务和备份计时器；登记 SSH 公钥、完成容器节点登录并启动运维服务后，运行 Actions 的 `check`。业务切换时再执行完整安装和 `deploy`。

通过 `qanda-db restore` 恢复数据库时，应用保持停止，恢复成功并更新数据库统计信息后清空本项目 Redis，再开放应用；清理缓存失败时保持停止供管理员核查。这样可避免恢复后的内容版本号复用旧题量。容量工具的逐轮基线恢复同样清空自己的临时 Redis。

## GitHub 与 Tailscale

仓库 Secret `DEPLOY_TARGETS` 保存两个节点的私有配置；应用提供端密钥留在服务器。每个工作流只引用对应所有者的凭据：

| 工作流 | 目标与组件 | Tailscale 身份 | 受限 SSH 凭据 |
| --- | --- | --- | --- |
| `deploy-backend.yml` | `backend` 节点 | `BACKEND_TS_OAUTH_CLIENT_ID`、`BACKEND_TS_AUDIENCE` | `BACKEND_DEPLOY_SSH_KEY`、`BACKEND_DEPLOY_SSH_KNOWN_HOSTS` |
| `deploy-frontend.yml`（Deploy admin） | `frontend` 节点 `admin` 组件 | `FRONTEND_TS_OAUTH_CLIENT_ID`、`FRONTEND_TS_AUDIENCE` | `FRONTEND_DEPLOY_SSH_KEY`、`FRONTEND_DEPLOY_SSH_KNOWN_HOSTS` |
| `deploy-web.yml`（Deploy web） | `frontend` 节点 `web` 组件 | `WEB_TS_OAUTH_CLIENT_ID`、`WEB_TS_AUDIENCE` | `FRONTEND_DEPLOY_SSH_KEY`、`FRONTEND_DEPLOY_SSH_KNOWN_HOSTS` |

两位所有者分别在自己的 Tailnet 建立 GitHub OIDC trust credential，scope 仅 `auth_keys`，标签为 `tag:qanda-ci`。使用 GitHub 返回的当前仓库身份前缀构造 Subject，限定 `refs/heads/main`；自定义 claim `workflow_ref` 分别限定为 `<当前仓库全名>/.github/workflows/deploy-backend.yml@refs/heads/main`、`<当前仓库全名>/.github/workflows/deploy-frontend.yml@refs/heads/main` 和 `<当前仓库全名>/.github/workflows/deploy-web.yml@refs/heads/main`。当前仓库名为 `qandas`，仓库级 Secrets 分别保存对应工作流的凭据。`Deploy web` 与管理端发布共用 `frontend` 节点的 `DEPLOY_TARGETS` 和同一 `qanda-deploy` SSH 部署密钥，但 OIDC 信任凭据单独建立，避免放宽已有凭据的 `workflow_ref` 限定；Tailscale 策略中既有的 `tag:qanda-ci` 到前端节点 `tcp:2222` 授权同时覆盖两个前端工作流，无需新增端口授权。

在 [Tailscale Trust credentials](https://console.tailscale.com/admin/settings/trust-credentials) 中选择 **Credential → OpenID Connect**，Issuer 选择 GitHub，填入 Subject 和本节点的 `workflow_ref`，权限只选 **Auth Keys → Write**，授权标签选择 `tag:qanda-ci`。生成后把 Client ID 和 Audience 分别存入上表对应的 GitHub Secrets。该方式使用 GitHub 的短期身份令牌；Client ID 和 Audience 是身份标识。[官方配置说明](https://tailscale.com/docs/features/workload-identity-federation)

Subject 使用 `gh api repos/<当前仓库全名>/actions/oidc/customization/sub` 返回的 `sub_claim_prefix`，再追加 `:ref:refs/heads/main`。实际账号、仓库 ID 和完整授权值保存在仓库外的私有配置中。仓库更名后重新核验 Subject 与 `workflow_ref`，因为浏览器地址重定向不会更新 OIDC 字段。

每位所有者在自己的策略中允许 CI 访问本地题小搭节点的 `2222`。下面以后端节点为例；管理端使用指向容器私网地址的 `qanda-frontend` 主机别名，模板见 `deploy/tailnet-frontend-policy.example.json`。保留现有个人管理规则，移除与本次授权冲突的全网放行规则以及旧 CI 对宿主机 SSH 的授权。

```json
{
  "tagOwners": { "tag:qanda-ci": ["autogroup:admin"] },
  "grants": [
    { "src": ["tag:qanda-ci"], "dst": ["tag:qanda-backend"], "ip": ["tcp:2222"] }
  ]
}
```

`2222` 使用经过 Tailscale 的普通 OpenSSH，服务器强制执行 `remote-entry.py`。CI 入口开放 `deploy`、`rollback`、`status`、`release-logs`，前端工作流在动作后附加固定组件参数 `web` 或 `admin`（`sudoers` 按精确参数白名单放行，组件参数只在前端节点有效）。Actions 的 `GITHUB_TOKEN` 授予 `contents: read`，通过 SSH 标准输入传入；请求仅临时保存在 `/run` 的受限文件中（前端组件按 `release-request-<组件>.json` 分开存放），下载通过官方 HTTPS 请求传递短期凭据，不跟随重定向。凭据不写入 URL、源码目录、构建上下文或发布日志。仓库下载地址由服务器固定，构建请求接受节点角色、完整 SHA、操作标识及短期凭据。

SSH 私钥在 runner 的私有临时目录中使用，结束时删除。`*_DEPLOY_SSH_KNOWN_HOSTS` 分别使用 `qanda-backend`、`qanda-frontend` 主机别名和所有者核验过的服务器公钥；连接强制检查服务器身份。首次安装后，从受信任的管理通道读取 `/etc/qanda/ssh_host_ed25519_key.pub` 并保存到对应 Secret。

## 发布与回滚

手动部署固定使用触发时的 `main` SHA。CI 在 Actions 完成完整测试及镜像候选验证（`scope` 分别为 `web`、`admin` 或 `backend`）；服务器使用同一 SHA 重新构建发布产物。后端执行 Maven 打包并跳过重复测试；学生端与管理端各自按 lockfile 安装共享内容包及自身依赖（`apps/web` 或 `apps/admin`），再执行 build，分别构建 `deploy/web.Dockerfile` 或 `deploy/admin-web.Dockerfile` 镜像。构建使用固定摘要的 JDK 21、Node 24 容器和 pnpm 11.25.0，应用运行镜像沿用现有 Dockerfile。构建容器使用非 root 身份，只挂载临时源码与依赖缓存。镜像使用 Docker Engine 默认 Buildx 构建器及已下载的运行时基础镜像，镜像构建步骤限制为 1 CPU、1 GiB 内存。后端每节点同时接受一个发布任务；前端节点 `web` 与 `admin` 组件各自接受一个发布任务，但服务器对源码编译阶段使用全局文件锁 `/var/lib/qanda-deploy/build.lock` 串行执行（构建容器名分别为 `qanda-release-build-web`、`qanda-release-build-admin`、`qanda-release-build`），防止并发编译超出内存上限。镜像标签除 `qanda.role` 外还校验 `qanda.component`，防止跨组件回滚错用镜像。

服务器需安装 Python 3、Docker Engine 和 Buildx，并能访问 `codeload.github.com`、Maven、npm 与相应基础镜像仓库。后端 JRE 和管理端 Nginx 基础镜像会在应用编译前下载并缓存，镜像构建使用该本地副本。源码构建要求至少 1.25 GiB（1280 MiB）可用内存和 5 GiB 空闲磁盘：构建容器上限为 1 GiB，另留 256 MiB 主机余量；构建期间旧服务保持运行，其已用内存不能抵扣这一要求。可用内存取自 `MemAvailable`，不计入 swap。资源不足时报告当前可用内存并保留旧服务。该检查与应用切换预检分开：后端首次启动要求 1.5 GiB，已有版本更新要求 384 MiB。依赖缓存位于 `/var/cache/qanda-build`；临时源码在 `/var/lib/qanda-deploy` 下按任务创建并清理。离线基础设施包继续通过 `QANDA_PREPARE_INFRA` 单独准备。发布记录保存 SHA、操作标识和本地 image ID，镜像须匹配来源、版本和节点角色标签。发布前检查当前与上一版本本地镜像可用；回滚使用同一部署体系保留的镜像。

后端流程为：资源预检 → 获取源码 → 构建应用与镜像 → 在线备份 → 使用临时数据库和队列验证镜像及重复初始化 → 增量升级并校验当前库 → 停止旧后端应用组 → 启动 API、worker、monitor 和 MCP → 检查 readiness。前端单个组件流程为：资源预检 → 获取源码 → 构建该组件应用与镜像 → 提取该组件静态资源到独立目录（学生端 `/srv/qanda/web-assets`，管理端 `/srv/qanda/admin-web-assets`，互不覆盖）→ 仅停止并更新该组件容器（`web` 或 `admin`）→ 检查该组件健康与页面标题、`/api/v1/health`（`web` 组件另检查公网 MCP 资源元数据与授权挑战）。构建期间旧服务继续运行，应用切换只影响当前组件、可能有数秒停机；持久数据保留，客户端沿用原幂等键重试。`Deploy web` 的回滚只恢复 `web` 组件上一版本，`Deploy admin` 的回滚只恢复 `admin` 组件上一版本。

失败时恢复与当前数据结构及客户端合同配套的应用版本，禁止回退到会重新判题或无法读取加密资料的版本。空库由 `schema.sql` 初始化；已有生产库先在线备份，再执行部署入口支持的增量字段更新和结构校验。结构不符时停止发布，核实兼容迁移与恢复方案，禁止清空生产数据库、队列、附件或客户端未同步数据。客户端、队列正文及仍在使用的密钥必须配套。成功同步正文在三十天后分批移除，幂等回执继续保留；旧摘要密钥必须保留至对应回执生命周期结束。启动检查要求当前正文可空的结构。

`/api/v1/health` 保持原响应。容器使用内部 `/actuator/health/readiness` 检查数据库、队列、附件目录及 worker 消费状态。Actuator 不经公网网关转发。入口覆盖外来转发头，后端只信任固定的应用网关地址。

后端发布包含 `bank-mcp`。后端和管理端节点的 `production.env` 应设置同一个 `QANDA_MCP_RESOURCE`，值为管理端 HTTPS 地址加 `/mcp`。分机部署沿用 `PRODUCTION_API_UPSTREAM` 指定的 HTTPS 网关。控制程序、应用 Compose 和后端网关路由须先更新，再依次发布后端和管理端。后端发布时会渲染共享路由，路由有变化时先校验 Nginx 配置，再重载。

后端先用隔离数据库启动候选镜像，确认 MCP 返回的资源地址、API 认可的资源地址和 API 健康状态。应用启动后继续观察容器健康，网页答题端发布另经公网校验资源发现地址。后端发布记录同时保存 `backend` 和 `mcp` 镜像摘要，手动回滚和启动失败恢复都会按记录还原。恢复到首次接入 MCP 之前的记录时，发布程序移除新增的 MCP 容器。

发布任务由 systemd 独立运行，服务器总时限六十分钟，Actions 部署 job 时限七十五分钟。日志按操作标识增量读取并过滤凭据；Actions 中断或暂时断线后，服务器继续运行，后续 `check` 可查询最终结果。源码、构建或健康检查失败均让本次 Actions 失败；健康检查通过且运行 SHA 与本次操作一致后才成功。

安装、`status` 和 systemd 退出处理会识别重启或超时留下的非终态任务，清理本次构建资源并记录失败；若已进入应用切换，则尝试恢复当前已确认版本。固定基础设施镜像在本机存在时直接复用，缺失时才下载。发布入口只接受固定源码 SHA、节点角色、操作标识及短期源码凭据；镜像使用本地 image ID 和来源标签校验。

操作由 systemd 服务执行，SSH 或 Actions 断开不会终止已开始的更新。后端状态为 `/var/lib/qanda-deploy/operation.json`，当前、上一版本和期望版本保存在同目录，服务名为 `qanda-release.service`。前端节点按组件隔离保存于 `/var/lib/qanda-deploy/components/web/` 与 `/var/lib/qanda-deploy/components/admin/`，对应 transient 单元 `qanda-release-web.service` 与 `qanda-release-admin.service`。管理员查询：

```sh
# 后端节点
sudo /usr/local/sbin/qanda-deployctl status
sudo journalctl -u qanda-release --no-pager -n 100

# 前端节点（组件取 web 或 admin）
sudo /usr/local/sbin/qanda-deployctl status admin
sudo /usr/local/sbin/qanda-deployctl status web
sudo journalctl -u qanda-release-admin --no-pager -n 100
```

若服务器在操作中重启，先对照 `current.json`、`desired.json` 和容器状态恢复上一成功应用组；确认后由管理员将操作状态标记为失败。不要直接覆盖未核对的状态或排队请求。

## 管理端迁移 `/admin` 与网页端首次上线切换

已上线的 `frontend` 服务器原先由 `web` 容器在 `18083` 提供根路径管理端。切换到“学生端在 `/`、管理端在 `/admin/` 且独立发布”的结构时，按以下顺序执行（合并 PR 本身不会部署）：

1. 在前端所有者的 Tailscale 管理后台新建一个 GitHub OIDC trust credential（scope 仅 `auth_keys`、标签 `tag:qanda-ci`、`workflow_ref` 限定为 `<当前仓库全名>/.github/workflows/deploy-web.yml@refs/heads/main`），把生成的 Client ID 和 Audience 保存为仓库 Secrets `WEB_TS_OAUTH_CLIENT_ID` 与 `WEB_TS_AUDIENCE`。`FRONTEND_*`、`DEPLOY_TARGETS` 和服务器上的 `qanda-deploy` 公钥保持不变。
2. 在 `frontend` 服务器上用管理员账号拉取包含本变更的最新 `main` 源码，先确认没有正在运行的旧发布任务（安装器也会检查），执行 `sudo bash deploy/install.sh`。安装器会安装新版 `compose.application.yml`、控制器、`source_build.py`、`remote-entry.py` 和 `sudoers`，创建 `/srv/qanda/admin-web-assets`，并把 `/var/lib/qanda-deploy` 根目录下旧的单组件状态文件（`current.json`、`previous.json`、`operation.json` 等）归档到 `legacy-frontend-state-<时间戳>/` 子目录。此步**不会停止或重建正在运行的旧 `web` 容器**，公网管理端照常可用。
3. 在 GitHub Actions 运行 **Deploy web → `check`**，先确认新凭据、SSH 与服务器多组件状态接口连通。
4. 在 GitHub Actions 运行 **Deploy admin → `check`** 和 **`deploy`**。它只构建 `apps/admin`（`base=/admin/`）并在 `127.0.0.1:18084` 启动新服务 `admin`，健康检查请求容器本机地址核对标题“题小搭管理端”。公网流量此时仍全部由旧 `18083` 承载。
5. 服务器管理员备份宿主机当前站点配置后，用仓库新版 `deploy/nginx-site.conf` 替换该虚拟主机配置（例如 `sudo cp deploy/nginx-site.conf /etc/nginx/sites-available/qanda.zhoust.cn`，实际路径以服务器启用文件为准），执行 `sudo nginx -t && sudo systemctl reload nginx`。此后 `https://qanda.zhoust.cn/admin/` 与 `/agent-authorize` 的 302 跳转已指向新管理端容器；根路径 `/` 暂时仍是旧管理端页面。
6. 在 GitHub Actions 运行 **Deploy web → `deploy`**。它构建 `apps/web` 并替换 `18083` 的 `web` 容器为学生网页答题端，校验根路径标题“题小搭 · 题库练习”、公网 API 健康与 MCP 元数据/授权挑战。

切换完成后的注意事项：
- 管理端原根路径书签（如 `https://qanda.zhoust.cn/dashboard`）需改为 `https://qanda.zhoust.cn/admin/dashboard`（唯一保留根路径跳转的页面是 OAuth 必需的 `/agent-authorize`）。
- 两个组件首次上线均不继承旧单组件回滚记录；首次发布成功后各自生成 `previous.json`，后续 `rollback` 只回退本组件的历史版本。若首次 `web` 切换因健康检查失败而停止（控制器在 `current.json` 不存在时不做回退），可在归档目录或 `docker images` 中找到旧镜像核对后重新部署，或在完成新 Nginx 切换前先恢复 `web` 容器。
- 验收清单：根路径学生端可选题与登录练习、`/api/v1/health` 返回 `UP`、`/admin/` 登录与题库/监控 SSE 正常、`/agent-authorize?...` 授权页在保留参数下正常打开、分别执行两个工作流的 `rollback` 只影响对应组件。

## 备份与隔离恢复

每天 UTC 03:30 及发布前备份 PostgreSQL、附件、运行配置和部署状态，输出到 `/var/backups/qanda`，使用 `/etc/qanda/backup.key` 加密并记录 SHA-256。密钥应单独保管到仓库外；备份不包含解密密钥。备份文件及摘要保留三十天，任务在写入新备份后删除超过期限的历史文件，与[用户协议与隐私政策](legal-documents.md)声明的期限一致。

```sh
sudo /usr/local/sbin/qanda-backup
sudo /usr/local/lib/qanda/restore-check.py /var/backups/qanda/<备份文件>.tar.enc
```

恢复检查解密到进程内存，在随机命名的临时 PostgreSQL 容器中恢复，逐项核验题库图片摘要，最后删除该次临时容器及其匿名卷。它不会连接或写入生产数据库。

RabbitMQ 持久卷保存未消费的答题正文，数据库备份不能代替队列备份。普通发布始终保留队列卷。当前备份保存在服务器本机，不能覆盖整机故障；正式生产前需配置独立备份存储，并验证数据库、附件和队列的一致性恢复。

## 管理员备份与恢复

服务器管理员通过 `qanda-db` 导出备份或向空库恢复备份。数据库端口保持在私有 Docker 网络内，业务数据通过管理端 Excel 导入。

```sh
sudo qanda-db export /受保护目录/qanda.dump
sudo qanda-db restore /受保护目录/数据.dump
```

导出通过在线一致性快照生成 `pg_dump` 自定义格式文件及 SHA-256，文件权限为 `600`，目标文件必须不存在。它只包含专用数据库，附件和运行密钥使用完整加密备份一并迁移。导出包含账号与密码摘要等私有数据，迁移后按保管规则处理文件。

恢复与部署共用互斥锁，先备份，再暂停应用写入，以单事务和遇错退出方式执行。完整 dump 仅恢复到经过检查的空库；失败时保留暂停状态，供管理员核对。备份中的附件和运行密钥需要配套恢复，恢复前在隔离环境演练。

日常用户及题库数据使用[管理端 Excel 导入导出](excel-import-export.md)，由业务层校验权限、唯一性、关联关系及内容版本。

## 双服务器与容器运维

管理端和公网 HTTPS 网关留在现有服务器；API、worker、monitor、PostgreSQL、RabbitMQ、附件和指标放在后端所有者的服务器。首次拆分时曾为独立后端初始化空库。后续版本升级使用在线备份和增量迁移，保留现有库、队列、附件及历史回执。部署入口在旧服务运行期间先核查候选版本和数据库，迁移校验通过后才切换服务。迁移记录保存在 `schema_migration`。

两位所有者分别在自己的 Tailnet 登记题小搭容器节点。每台运行独立的 `qanda-tailnet` Compose 项目，只转发受限运维端口；后端节点使用 `tag:qanda-backend`，管理端保留现有用户身份。两端部署工作流分别进入各自 Tailnet，读取相应凭据并操作本地题小搭节点。管理端和小程序分别通过公网 HTTPS 访问后端网关。

### 部署、调试与业务访问

| 连接 | 用途 | 权限范围 |
| --- | --- | --- |
| 后端 Actions → 后端题小搭节点 `2222` | 发布、回滚、发布状态 | 后端镜像与 API、worker、monitor |
| 管理端 Actions → 管理端题小搭节点 `2222` | 发布、回滚、发布状态 | `admin` 组件镜像与 `admin` 服务 |
| 网页端 Actions → 管理端题小搭节点 `2222` | 发布、回滚、发布状态 | `web` 组件镜像与 `web` 服务 |
| 获授权的操作者 → 题小搭节点 `2222` | 容器状态、日志、Shell、重启 | 当前节点所属应用容器 |
| 管理端 → 后端公网网关 `80/443` | API、附件、监控与 SSE | 指定管理端公网 IPv4 与独立网关凭据 |
| 小程序 → 后端公网网关 `443` | 用户 API、目录、练习与附件 | 业务会话、资源权限及来源 IP 限流 |

后端 `qanda-public-gateway.service` 在独立容器中发布 IPv4 `80/443`，仅转发 `/api/v1/`，将监控及统计请求路由至 monitor，SSE 关闭缓冲并保持一小时读取超时。小程序直接访问 HTTPS 用户接口，认证及权限由业务 API 校验。`/api/v1/admin` 及其子路径只允许配置的管理端公网 IPv4，并要求两端独立保存的 32 字节随机凭据；该凭据不进入小程序。管理端覆盖外来网关凭据，后端网关在进入业务应用前移除该头。直连请求使用真实连接来源，只有同时通过来源和凭据校验的管理端代理可传递用户地址。应用只信任固定网关地址 `172.29.71.30` 的转发信息。数据库、队列、Redis、Actuator 和运维 SSH 不经此入口暴露。

管理端入口为 `https://qanda.zhoust.cn/admin/`，网页答题端入口为 `https://qanda.zhoust.cn/`，小程序 API、内容审核取件及微信回调使用后端域名 `https://qanda.api.zhoust.cn`。后端域名直接解析到轻量应用服务器；云防火墙 TCP 443 允许公网客户端访问，管理接口的来源限制在网关执行。管理端的 HTTPS 上游启用证书链、主机名和 SNI 校验。首次可先使用 HTTP 部署：仅开放健康接口，并移除请求头、正文和查询参数后转发。只要双机业务上游仍有 HTTP，管理端便在发送至公网前拒绝其他 API 请求；后端 HTTP 入口也拒绝健康接口以外的业务转发。证书配置完成前通过受信运维通道验证登录及业务数据。

私有目标文件的 `service_ip` 保存节点在本方 Tailnet 中的地址，供本方 CI 使用；管理端的 `public_ip` 保存实际公网出口 IPv4，后端的 `public_api_url` 保存公网 HTTP 或 HTTPS origin。宿主机管理地址保留在 `server`。操作者继续使用各自现有的管理连接与个人调试公钥。

### 服务器端权限

`qanda-ops.service` 运行独立 OpenSSH 实例，只监听题小搭 Docker 网桥地址的 `2203`。Tailscale 容器把私网 `2222` 转发到这里。CI 和调试账号分别使用部署公钥、个人调试公钥；`ForceCommand` 固定执行 `remote-entry.py`，`DisableForwarding` 禁用 SSH 转发。

`qanda-deploy` 可提交发布、回滚和查询状态。`qanda-debug` 可对后端的 `api`、`worker`、`monitor`、`bank-mcp` 或前端节点的 `web`（学生网页端）、`admin`（管理端）执行 `containers`、`logs`、`shell`、`restart`（`containers` 自动跳过尚未部署的组件）。脚本检查 Compose 项目、服务、挂载、网络和容器权限，再调用 Docker；Shell 在目标容器内执行。调试权限能够读取该应用容器中的运行文件及项目密钥，应只授予需要排障的操作者。

操作者在仓库外的 SSH 配置中登记节点别名、端口 `2222`、账号 `qanda-debug`、个人私钥和已核验的服务器公钥后，可运行：

```sh
ssh qanda-backend-ops containers
ssh qanda-backend-ops logs api --follow
ssh -t qanda-backend-ops shell api
ssh qanda-backend-ops restart api
```

`network-guard.py` 只管理带 `QANDA-` 前缀的规则和题小搭网桥：保留连接回复，仅允许网关容器访问宿主机的受限 `2203`，阻止其他新增宿主机连接、其他私网、云元数据和其他项目的映射端口。后端自己的应用和数据网络保留正常通信。宿主机安全代理可在项目前方放置仅含 DROP、REJECT 或 RETURN 的独立链；校验逐条核对其内容，遇到放行、嵌套跳转或 goto 仍要求项目保护在前。当前要求 Docker 使用 iptables 后端，并具备 `iptables` 和 `ip6tables`。

`qanda-tailnet.service` 在隔离规则和受限 SSH 就绪后启动容器；网络容器由 systemd 管理重启。日常应用发布保留控制连接，回读防火墙规则、节点身份、转发配置和健康状态。容器使用宿主机内核，宿主机管理员仍负责系统更新和容器边界维护。

### 首次接入与切换

1. 各所有者记录已有服务、网络、资源和原部署文件，在私有文件中保存节点参数。后端首次完整安装时由安装器交互生成权限 `600` 的 `production.env`；管理端只保留自身所需参数。
2. 各自建立 CI 身份和受限访问规则。分别参考 `deploy/tailnet-backend-policy.example.json` 与 `deploy/tailnet-frontend-policy.example.json`，替换模板地址并填入实际操作者。合并到各自现有策略并核对原有管理权限，限制可能覆盖隔离规则的全网授权。
3. 所有者通过现有管理通道安装部署工具和项目网络，登记 Tailscale 容器身份；首次认证只针对容器节点。在仓库外生成权限 `600` 的独立网关密钥，核对两端的运维地址、管理端公网出口和后端公网 origin。通过下面的渲染命令生成 `node.json`、`node.env`，以 root 所有、权限 `600` 安装到对应服务器。
4. 将两种 SSH 公钥分别安装为 `/etc/ssh/qanda-authorized-keys/qanda-deploy` 和 `qanda-debug`，目录权限 `755`、文件权限 `644`，均由 root 管理。部署私钥进入对应 GitHub Secret，调试私钥留在操作者本地。完成服务器公钥核验后启用受限入口。
5. 启动受限入口并验证运维端口授权，防火墙放行前端节点至后端的业务端口，通过后端 Actions 初始化空库和发布后端。前端节点实测后端公网健康接口后，再通过管理端 Actions 和网页端 Actions 分别更新 `admin` 与 `web` 组件并安装宿主机 Nginx 分流配置；证书配置完成后分别验证业务、附件、监控流、MCP OAuth 授权跳转和微信回调。
6. 确认新路径正常后，停用旧 API、worker、monitor 和题小搭基础服务，核对其他项目。管理端角色安装会停用旧题小搭备份计时器。首次拓扑切换保留原节点配置和镜像作为恢复入口；之后两个工作流各自回滚自己的应用版本。

```sh
umask 077
openssl rand -hex 32 > "$HOME/.config/qanda/production/gateway.key"
python3 deploy/targets.py "$HOME/.config/qanda/production/targets.json" \
  --render "$HOME/.config/qanda/production/rendered" \
  --gateway-key-file "$HOME/.config/qanda/production/gateway.key"
```

渲染只写本地私有文件。分别通过各所有者的管理通道安装，再更新仓库 Secret `DEPLOY_TARGETS`。真实地址、账号和凭据保存在仓库外；两个工作流各自的部署身份在自己的 Tailnet 生效。

### 后端 HTTPS 配置

证书由管理员准备，私钥及完整证书链分别安装为 `/srv/qanda/private/public-tls/privkey.pem` 和 `fullchain.pem`。私有父目录由 root 持有、权限 `700`；挂载目录权限 `755`，证书链权限 `644`，私钥由 UID/GID `101:101` 持有、权限 `600`。网关以该非特权身份读取证书。

将 `/srv/qanda/public-gateway/https.conf.disabled` 复制为同目录的 `https.conf.template`，保持 root 所有、权限 `644`。在现有容器中渲染并校验，通过后重载，HTTP 健康入口保持可用：

```sh
sudo docker exec qanda-public-gateway sh -ec '
  envsubst "\$QANDA_GATEWAY_ALLOWED_CLIENT \$QANDA_GATEWAY_KEY" \
    < /etc/nginx/templates/https.conf.template > /etc/nginx/conf.d/https.conf
  nginx -t
  nginx -s reload
'
```

随后将私有目标文件的 `public_api_url` 改为 `https://qanda.api.zhoust.cn`，重新渲染并安装两端配置，通过管理端 Actions 重新部署以更新上游。将内容审核公网地址更新为相同 origin，并在微信平台登记对应回调及小程序合法域名。核对小程序直连、用户认证、管理接口来源限制、公网健康接口、首管登录、附件与 SSE 重连，再开放业务使用。证书续期后须校验并重载网关；配置及证书随加密备份保存。

### 验收

本地先运行 `python3 -m unittest discover -s deploy/tests -v`。在隔离 Linux Docker 主机运行 `sudo python3 deploy/tests/tailnet_integration.py` 与 `sudo python3 deploy/tests/operations_integration.py`，验证代理、防火墙和实际 OpenSSH 调试入口；网络测试遇到已有项目防火墙链会停止。

线上分别验证两个 Actions 的部署与回滚、个人容器日志和 Shell、禁止访问的主机与其他项目、原有管理连接，以及管理端到后端的实际公网业务链路。HTTPS 与实际 SSE 重连需要在证书启用后验收。

## 配套版本与内容检测

应用和 API 使用当前合同及结构校验。已有数据库结构不一致时停止启动，保留生产数据并核实迁移方案；API、worker、monitor、小程序和管理端使用配套源码验收。部署前核实备份、恢复和队列处理条件。

官方内容检测使用仓库外私有配置，参数和回调要求见[内容安全接入](content-safety.md)。公网网关对专用取件和平台回调关闭访问日志，应用不记录媒体取件令牌。平台登记、实际权限、真机分享、备案、合法域名和隐私指引分别核验后记录证据。

### 小程序答题长连接

微信后台的 socket 合法域名配置为 `wss://qanda.api.zhoust.cn`。公网网关对 `/api/v1/practice/writer-socket` 单独转发 `Upgrade` 与 `Connection: upgrade`，关闭缓冲，读取超时七十五秒；原有认证、来源保护与 TLS 继续生效。部署后通过公网实际 WebSocket 握手和手机微信校验，开发者工具关闭域名校验不能作为手机验收依据。公网网关模板独立安装，首次启用本功能时同步更新 `deploy/public-gateway-routes.inc` 对应的服务器模板，先执行 `nginx -t`，再重建网关并核验健康与 HTTPS 接口。

练习连接启用后，API 容器上限为 576 MiB，JVM 堆维持 256 MiB；worker 与 monitor 配额沿用现值。448 MiB 的旧上限在隔离连接压测中触发 OOM，API 需为连接缓冲及 JVM 非堆内存保留余量。更新服务器的 `compose.application.yml` 后再启动候选版本，并核对容器实际限制。

公网网关使用 `public-gateway-nginx.conf`，每 worker 8192 个连接槽、文件句柄上限 32768，TLS 缓冲为 4 KiB，容器上限为 256 MiB。连接槽同时计入客户端和上游连接，见 [Nginx 说明](https://nginx.org/en/docs/ngx_core_module.html#worker_connections)。首次启用时一并安装 `/srv/qanda/public-gateway/nginx.conf` 并更新 `compose.public-gateway.yml`；验证新配置后重建网关，核对实际文件句柄与内存上限。
