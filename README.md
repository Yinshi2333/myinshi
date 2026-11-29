# 引识Yinshi

一个只有你和你的密码能进的私人小站——**记录**与**文件**两件事，全部内容存在 Cloudflare R2，不占甲骨文服务器磁盘。

## 结构

```
index.html      主界面（海洋 / 天空 / 礁壁）+ 记录 + 文件 + 参数
styles.css      样式
app.js          前端逻辑
worker/worker.js  Cloudflare Worker（接口 + 额度熔断）
report.sh       甲骨文额度上报（每 5 分钟）
oracle-init.sh  甲骨文服务器一键初始化
styles.css      样式（轻雅灰、颗粒质感）
app.js          全部前端逻辑
worker/worker.js  API（Cloudflare Worker，管记录、文件、统计、额度保护）
report.sh       甲骨文服务器状态上报脚本（每 5 分钟，纯出站）
部署指南.md     从零到上线的完整步骤
```

## 三个密码

| 密码 | 作用 |
|---|---|
| 页面密码 | 进入「记录」页、「文件」页 |
| 每条记录 / 每个文件自定义 | 打开对应的那一条 |
| 主人密码 | 主人通用密码，可打开任何记录与文件 |

## 额度保护

任一指标达到免费额度的 **90%**，全站自动停止登录与写入（只保留参数页供诊断），释放空间或次月重置后自动恢复：

- Cloudflare R2 存储 10 GB
- R2 写入 100 万次 / 月、读取 1000 万次 / 月
- 甲骨文磁盘占用 90%
- 甲骨文出站 10 TB / 月

详见 [部署指南.md](部署指南.md)。

## 相关仓库

运维脚本（甲骨文 A1 抢容量、OCI 密钥生成）已独立到：
[Yinshi2333/oracle-a1-tool](https://github.com/Yinshi2333/oracle-a1-tool)

本仓库只放网站代码，不再包含 `tools/`。
