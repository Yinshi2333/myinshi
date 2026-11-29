# AGENTS.md · repo-myinshi

> 给 AI 助手（和未来的自己）看的项目卡片。改代码前先读这份。

## 一、定位

**引识 Yinshi 正式站** —— 私人小站，只做两件事：**记录** 与 **文件**。全部内容存在 Cloudflare R2，不占甲骨文服务器磁盘。

- **状态**：🟢 线上主线，唯一活跃版本
- **版本**：`2.0.2`（见 `VERSION`，每次改动必须同步）
- **仓库**：`github.com/Yinshi2333/myinshi`（本机已 init git，有远程）
- **域名**：`myinshi.com` / `www.myinshi.com`
- **接口**：`https://api.myinshi.com`（Cloudflare Worker，名 `yinshi-api`）

## 二、线上架构

```
访客 → myinshi.com / www.myinshi.com
          │  甲骨文服务器 · 宝塔 Nginx · /www/wwwroot/www.myinshi.com
          │  证书：acme.sh（每日 03:00 / 04:00 双保险续期）
          ▼
   Cloudflare Worker（yinshi-api）→ R2 桶 yinshi-files
          ▲  记录正文 + 文件本体 + 统计数据，全在 R2
          │  每 5 分钟上报磁盘 / 出站流量 / 负载（纯出站，不开端口）
   甲骨文服务器 /root/.yinshi-report/report.sh
```

**服务器只发静态文件，后端 100% 在 Worker。** 不要往服务器上加后端逻辑。

## 三、文件结构

| 文件 | 作用 | 注意 |
|---|---|---|
| `index.html` | 主界面（海洋/天空/峭壁/礁石）+ 记录 + 文件 + 参数 | 19 KB，含内联 SVG 图标 |
| `styles.css` | 样式，轻雅灰 + 颗粒质感 | 22 KB |
| `app.js` | 全部前端逻辑 | 35 KB，无框架无构建 |
| `worker/worker.js` | API：记录 CRUD / 文件 / 统计 / 额度熔断 | 27 KB，**唯一后端** |
| `report.sh` | 甲骨文状态上报，crontab 每 5 分钟 | 装到 `/root/.yinshi-report/` |
| `oracle-init.sh` | 新机器一键初始化（防火墙/拉网页/装上报） | |
| `部署指南.md` | 从零到上线的完整步骤 | 比本文件详细 |
| `CHANGELOG.md` | 语义化版本记录 | **每次发布必写** |
| `VERSION` | 当前版本号 | 与 CHANGELOG 同步 |

无 `package.json`、无 node_modules、无构建步骤。**纯静态三件套 + 一个 Worker。**

## 四、常见操作

**本地预览**（页面能看，上传/登录需要线上 Worker）

```bash
cd repo-myinshi && npx serve .    # 或 python -m http.server 8080
```

**改完网页怎么上线**（三层都要动）

```bash
# 1) 本地提交
git add -A && git commit -m "2.0.x 说明" && git push

# 2) 服务器拉取（或让 GitHub Action 拉）
ssh 甲骨文主机 'cd /www/wwwroot/www.myinshi.com && git pull'

# 3) 前端三文件改了就要升 ?v= 版本号破缓存，否则用户看到旧页面
```

**Worker 改动**：改 `worker/worker.js` 后，必须在 Cloudflare 控制台（或 wrangler）重新部署，**GitHub push 不会自动部署 Worker**。

## 五、硬约定

1. **版本三同步**：`VERSION` + `CHANGELOG.md` + 前端 `?v=` 查询串，三者必须同一次改动里一起更新。
2. **语义化版本**：主版本 = 架构或功能整体升级；次版本 = 新增功能；修订号 = 修错微调。
3. **密码永远不进前端源码**。2.0.1 起所有口令只由 Worker 比对，前端不存任何明文或哈希。**不要退回这个设计。**
4. **额度熔断是产品特性，不是 bug**。任一指标 ≥ 90%（R2 存储 10 GB / R2 读写次数 / 甲骨文磁盘 / 出站 10 TB）全站锁登录与写入，只留参数页。不要「为了好用」把它调高或关掉。
5. **令牌带作用域**（2.0.2 起）：`HMAC("tok|exp|scope")`，`scope` ∈ `rec` / `fil` / `all`。记录页令牌调不动文件接口，反之亦然。改签名格式会让所有旧令牌失效——这是预期行为。

## 六、Worker 环境变量（在 Cloudflare 侧配，不在仓库里）

| 变量 | 用途 |
|---|---|
| `PAGE_PW` | 记录页密码 |
| `FILE_PW` | 文件页密码 |
| `PARAM_PW` | 参数页密码 |
| `MASTER_PW` | 主人通用密码，可开任何记录/文件 |
| `SECRET` | HMAC 签名密钥 |
| `BUCKET` | R2 绑定名（wrangler.toml 里配） |

## 七、坑（踩过的和会踩的）

- ⚠️ **别用 `../yinshi-web/worker/worker.js` 部署**。那是旧版单 `TOKEN` 架构（7 KB），同名 Worker `yinshi-api`，部署上去会**直接覆盖线上新版**，前端全崩。详见 `../yinshi-web/AGENTS.md`。
- ⚠️ **仓库 URL 里带着 GitHub PAT**（`git remote -v` 可见）。不要把 `.git/config` 拷给别人或上传到任何地方，也别在对话/截图里暴露。
- 小内存机器装依赖前先确认 1 GB swap 在位（2.0.1 那次宕机就是 OOM）。
- 磁盘扩容流程：`rescan` → `growpart` → `resize2fs`，当前 172 GB 可用，免费额度上限 190 GB。
- 下载链接签名 6 小时失效；登录令牌 7 天过期。用户反馈「链接失效」多半是正常过期。
- 爆破防护：同 IP + 客户端连续错 8 次锁 15 分钟，覆盖登录/记录/文件/参数四个入口。测试时别把自己锁了。

## 八、相关仓库

| 仓库 | 内容 |
|---|---|
| `Yinshi2333/myinshi` | 就是本项目，只有网站代码 |
| `Yinshi2333/oracle-a1-tool` | 抢 A1 容量、生成 OCI 密钥（本地目录 `../a1tool`） |
