<h1 align="center">题小搭</h1>
<p align="center">面向课程复习的题库与练习平台</p>

<p align="center">
  <img src="docs/visuals/readme/showcase.webp" alt="题小搭微信小程序、网页答题端与内容管理端界面总览" width="100%">
</p>

<p align="center">
  <a href="apps/miniapp/package.json"><img src="https://img.shields.io/badge/Miniapp-1.3.1-07C160" alt="微信小程序 1.3.1"></a>
  <a href="apps/web/package.json"><img src="https://img.shields.io/badge/Web-React%2018-149ECA" alt="React 18"></a>
  <a href="apps/api/pom.xml"><img src="https://img.shields.io/badge/API-Kotlin%202.2%20%7C%20Spring%20Boot%203.5-6DB33F" alt="Kotlin 2.2 与 Spring Boot 3.5"></a>
  <a href="docs/backend-architecture.md"><img src="https://img.shields.io/badge/Database-PostgreSQL%2017-4169E1" alt="PostgreSQL 17"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-7C3AED" alt="PolyForm Shield License 1.0.0"></a>
  <br>
  <a href="https://qanda.zhoust.cn/">在线体验</a> ·
  <a href="#应用与界面">应用与界面</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#工程结构">工程结构</a> ·
  <a href="#许可协议">许可协议</a> ·
  <a href="docs/README.md">项目文档</a>
</p>

支持单选、多选、判断、填空、简答、阅读题组六类题型，也可直接练习 Markdown 文档。后端使用 Kotlin、Spring Boot 与 PostgreSQL，通过 RabbitMQ 和 Redis 处理异步同步与缓存，并由独立 monitor 提供运行监控。

## 应用与界面

### 微信小程序 · [界面截图](docs/visuals/readme/miniapp.webp)

按课程题库与章节练习，支持答题预设、联合练习、模拟考试、错题收藏与学习复盘；已下载练习可在本机离线续答，联网后自动同步。

### 网页答题端 · [在线体验](https://qanda.zhoust.cn/) · [界面截图](docs/visuals/readme/web.webp)

支持按科目、题库和章节选题，提供顺序练习、随机练习、模拟考试与背题模式。游客可在当前浏览器试答 2 次；登录后可同步进度、重练错题和管理收藏。

### 内容管理端 · [生产入口](https://qanda.zhoust.cn/admin/) · [界面截图](docs/visuals/readme/admin.webp)

管理课程目录、题库与发布、Excel 数据、用户、公告和学生反馈，并提供 SSE 运行监控与练习同步状态查看。

## 快速开始

环境要求：Node.js 24、pnpm 11.25.0、JDK 21、Python 3、Docker；调试小程序需安装微信开发者工具。

1. 安装并构建共享内容包（仓库根目录执行）：

   ```sh
   npm --prefix packages/content-format ci
   npm --prefix packages/content-format run build
   ```

2. 初始化私有配置与管理员账号，并启动后端及依赖服务：

   ```sh
   node apps/api/scripts/backend.mjs init
   node apps/api/scripts/rebuild.mjs
   node apps/api/scripts/backend.mjs docker-up
   node apps/api/scripts/backend.mjs docker-bootstrap
   ```

3. 启动网页答题端（`http://127.0.0.1:5173/`）和内容管理端（`http://127.0.0.1:5174/admin/`）：

   ```sh
   pnpm --dir apps/web install --frozen-lockfile
   pnpm --dir apps/web dev --host 127.0.0.1

   pnpm --dir apps/admin install --frozen-lockfile
   pnpm --dir apps/admin dev --host 127.0.0.1
   ```

4. 微信小程序：在 `apps/miniapp` 执行 `npm ci && npm run build`，用微信开发者工具导入该目录，并在 `miniprogram/ext.json` 中配置接口地址。

私有配置项、测试账号、真机域名与联调环境见[开发与运行](docs/development.md)。

## 工程结构

| 目录 | 说明 |
| --- | --- |
| `apps/web` | React 网页答题端；生产通过 GitHub Actions **Deploy web** 发布 |
| `apps/miniapp` | 原生 JavaScript 微信小程序 |
| `apps/admin` | React + Arco Design 内容管理端；生产通过 **Deploy admin** 发布 |
| `apps/api` | Kotlin API、worker、monitor、数据库脚本与接口合同 |
| `apps/mcp` | 题库导入与内容管理 MCP 服务 |
| `packages/content-format` | 共享 Markdown、数学公式与代码内容解析 |
| `docs` | 产品规则、架构设计、部署流程与验收规范 |

## 许可协议

自有代码与内容采用 [PolyForm Shield License 1.0.0](LICENSE)（源码公开许可证，非 OSI 开源协议），版权归 **Rayce Zhou**。

- **允许**：个人学习、研究、修改、分发，以及不构成竞争的商业使用。
- **禁止**：提供与本软件或授权人基于本软件提供的产品相竞争的产品或服务；免费、不同界面、不同平台或不同语言实现同样构成竞争。
- **分发义务**：向接收者提供协议正文或[官方链接](https://polyformproject.org/licenses/shield/1.0.0)，并保留 `LICENSE` 中的 `Required Notice:` 行。`LICENSE` 已声明 `Licensor Line of Business:`，相关题库与课程复习业务停服后仍禁止竞争性使用。
- **边界**：第三方组件、外部导入题库与图片素材遵循各自许可。超出许可范围的使用需取得 Rayce Zhou 书面授权，完整条款以 [LICENSE](LICENSE) 英文正文为准。

## 文档

- [开发与运行](docs/development.md)：本地配置、测试账号与联调环境
- [产品规则](docs/product-rules.md)：访问范围、练习规则与内容管理
- [题库导入](docs/question-bank-import.md)：JSON 协议、模板与 MCP 导入
- [项目文档索引](docs/README.md)：架构、数据库、同步、监控与验收规范
- [生产部署与恢复](docs/deployment.md)：发布、检查与回滚流程
- [Git 工作流](docs/git-workflow.md)：分支、提交与协作约定
