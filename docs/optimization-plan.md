# StudyOnTV 优化方案说明

> 分析对象：本仓库当前工作区（`versionName 0.3.26` / `versionCode 31`，TV + Mobile 双 flavor）
> 分析方式：通读 Kotlin / 前端 / 构建脚本，拆解 APK 与打包产物，逐条核对文档与实现
> 本文只出方案，**未修改任何代码**。确认范围与优先级后再按阶段执行。

---

## 0. 摘要

**整体判断**：功能密度很高、离线优先、单人维护、已在真机跑通的项目。当前最需要的不是加功能，而是**堵住几个可被孩子/同网设备绕过的漏洞、收敛核心复杂度、补齐工程化**。

### 0.1 先看这 10 条（建议两周内处理）

| # | 问题 | 影响 |
|---|---|---|
| 1 | 孩子端默认加载 GA4 + Clarity（ID 写死），Clarity 属会话回放类 | 与"数据只在本机、不发孩子信息"的对外承诺冲突，国内网络还会拖慢加载 |
| 2 | 登录页"同意上传崩溃日志"是死代码，协议/隐私弹窗写着"正式条款待接入" | 同意链路不闭环，属于合规硬伤 |
| 3 | 管理面全程明文 HTTP，`X-Admin-Key` 直接传密码原文 | 同 WiFi 抓到一次即可长期接管（关管控、改密码、装包） |
| 4 | `day()` 只比对系统日期就清零额度 | 修改设备时间即可重置当日上限与免费时长 |
| 5 | `freeQuota > 0` 直接放行，短路了「时段」和「每日上限」判定 | 开了"每日免费时长"后，`allow` 模式的可用时段形同虚设 |
| 6 | 挑战次数只在全部答完时记账（`challenge_submit`） | 中途退出不计次，可无限重抽题目 |
| 7 | `/api/hello` 免鉴权、body 在鉴权前按 4 MB 分配、`ACAO:*` | 局域网内可探测设备、可打 OOM、可跨站爆破 |
| 8 | `display:grid` / flex `gap` 用在只支持 Chrome 37–53 的电视上 | 首页档位卡片、按钮间距在老电视上退化 |
| 9 | 无 Gradle Wrapper、lint 关闭 `abortOnError`、无 CI | 构建不可复现，改动没有门禁 |
| 10 | 更新实现已改为"只走蒲公英"，但文档、脚本、`Updater` 里仍保留 GitHub/镜像/update.json 一整套 | 约 120 行死代码 + 一份误导人的文档 |

### 0.2 一句话路线

`S0 止血（合规 + 可利用漏洞 + 前端不可用）→ S1 正确性修复（计时/额度/记账）→ S2 可测性重构（抽 core + 单测）→ S3 性能与体积 → S4 工程化`，单人约 4–5 周。

---

## 1. 现状

### 1.1 形态

```
┌──────────────── 被控设备（Android 5.0+，TV / 手机 两个 APK，零第三方依赖）────────────────┐
│ GateService（前台服务，1s tick）──► LearningEngine（额度/时段/挑战/SRS）──► LocalStore（SQLite v6）│
│      │                                  ▲                                                  │
│      ├─ GateOverlay / WatchAccessibilityService / GateActivity（三种管控页兜底）             │
│      └─ Foreground（UsageStats + 无障碍事件）                                                │
│                                                                                            │
│ LanServer（ServerSocket :8099，手写 HTTP/1.1）                                               │
│      ├─ /            孩子端页面（手写 ES5 + CSS，KaTeX 按需加载）                             │
│      ├─ /admin/      家长面板（React 预构建产物，直接从 assets 读）                            │
│      └─ /api/*       约 30 个接口，三种鉴权：家长令牌 / 集成令牌 / 本机 device token           │
│                                                                                            │
│ Pgyer（应用内更新）· Bugly（需同意）· GA4 + Clarity（默认开启）· Diag（本机日志）              │
└────────────────────────────────────────────────────────────────────────────────────────────┘

家长手机 / 电脑 ──同一 WiFi──► http://<设备IP>:8099/admin/ ──► 输管理密码 ──► 面板
```

### 1.2 规模

| 部分 | 文件 | 行数 | 备注 |
|---|---|---|---|
| Android（Kotlin） | 42 | 6 172 | `android.useAndroidX=false` |
| 家长面板（TS/TSX） | 45 | 4 129 | React 19 + Vite 6 + Tailwind 4 + shadcn/ui |
| 孩子端（JS/CSS） | 3 | 979 | 手写 ES5 |
| 构建产物 `admin/` | 45 | — | 已入库，2.4 MB |

### 1.3 构建链路

```
parent-ui/src ──npm run build──► admin/（入库）─┐
app/web（源，入库）────────────────────────────┼─► gradle Sync ─► assets ─► assemble{Tv,Mobile}{Debug,Release} ─► 蒲公英
data/seed.json（1000 题）──────────────────────┘                              └─► scripts/make-update-manifest.mjs（已无人读取）
```

APK 组成（`app-tv-debug.apk`，2.78 MB / 解压 6.7 MB）：

| 区块 | 解压 | 压缩后 | 说明 |
|---|---|---|---|
| `classes*.dex` | 2 981 KB | 1 115 KB | release 未开 R8 |
| `assets/admin/` | 2 395 KB | 841 KB | 主 chunk 1.4 MB + Recharts 333 KB + KaTeX ~580 KB |
| `assets/web/` | 719 KB | 396 KB | 其中 KaTeX ~600 KB（与 admin 重复） |
| `lib/`（Bugly） | 551 KB | 267 KB | 3 个 ABI |

### 1.4 已经做得好的地方（优化时不要丢）

- **鉴权设计扎实**：PBKDF2-HMAC-SHA1 6 万次 + 随机盐、常量时间比较、5 次失败锁定、记住登录只存令牌 SHA-256、集成令牌权限分 read/control 且按接口白名单。
- **更新有防降级**：下载后校验 SHA-256（若提供）并要求签名与已安装版本一致才允许安装。
- **静态资源服务不糙**：gzip 缓存、内容哈希长缓存、ETag 绑定版本号与安装时间。
- **历史性能坑踩过并修好**：usage 事件按小时压缩、UsageStats 增量查询、首次灌题用总题数判重、TV 退出时销毁 WebView。
- **孩子端确实守住了 ES5**（无箭头函数 / `let` / `const` / `Promise` / `fetch` / 模板串），兼容老电视的意图是认真的。

---

## 2. 问题清单

等级：**P0** 合规 / 安全 / 数据正确性；**P1** 明确缺陷或显著体验损失；**P2** 可维护性与性能；**P3** 细节。

### A. 正确性（计时、额度、记账）

| ID | 等级 | 位置 | 问题 | 建议 |
|---|---|---|---|---|
| A1 | P1 | `LearningEngine.kt:15` | `day()` 只比对 `startOfToday()`：时间前跳或回拨都会清零 `used_ms` / `credit_ms` / `free_quota_ms`，无跳变检测 | 用 `elapsedRealtime` 做锚点；跳变 >10 分钟记事件并冻结当日额度 |
| A2 | P1 | `LearningEngine.kt:167` | `freeQuota > 0` 直接返回 `reason=""`，跳过 `used >= cap` 与时段判定；`allow` 模式开了每日免费时长就变成全天可用 | 免费额度只并入余额扣减，不短路后续判定 |
| A3 | P1 | `LearningEngine.kt:1020` | `grantReward()` 直接 `credit_ms += tierMinutes`，不按每日上限裁剪（旧的按组流程有裁剪） | 统一 `min(每日上限 − 已用)` |
| A4 | P1 | `LearningEngine.kt:1160` + `LocalStore.kt:135` | 挑战次数只统计 `challenge_submit`（全部答完才写）；中途退出不计次，可无限重抽题目 | 开始即计次，或 abandon 也补一条 |
| A5 | P1 | `LearningEngine.kt:414` | 加练题答错时 `!correct && extraEnabled` 同样入池（没有 `wasExtra` 判断），池可自我增殖、本组可能答不完 | 只有基础题错答才加池，并给池设上限 |
| A6 | P1 | `LearningEngine.kt:590` | `scopedPool()` 不看 `due_at`，间隔重复只在旧的 `nextQuestion()` 里生效；默认挑战流下 SRS 实际失效 | 抽题统一按"到期优先"排序 |
| A7 | P1 | `LearningEngine.kt:226` | `active()` 无防御解析；`active_round` 一条脏数据就让 `status()` 恒定抛异常，管控彻底失效 | 状态加 `version`，解析失败即丢弃并记日志 |
| A8 | P2 | `LearningEngine.kt:102`、`Watchdog.kt:56` | 依赖 `Settings.Global "boot_count"`（API 24+）；Android 5–6 电视恒为 -1，跨重启的临时解锁计时会失准 | 缺失时用 `/proc/stat btime` 或"墙钟 + uptime"交叉校验 |
| A9 | P2 | `LearningEngine.kt:590-604` | 每开始一组都 `SELECT ... LIMIT 5000` 把整库读进内存，再过滤、`shuffled().sortedBy{}`：题库接近 5000 时进组明显变慢 | 过滤下推到 SQL（subject/level/type + 排除已用），只取需要的数量 |
| A10 | P2 | `LocalStore.kt:660` | `createBackup()` 固定 `limit=5000`：题库超过 5000 时，replace 前的自动备份与恢复会静默丢题，计数仍报全量 | 分页导出；恢复后校验条数，不一致则回滚 |
| A11 | P2 | `LocalStore.kt:71,93` | `recordProgress` / `recordWrong` 是"读—改—写"跨语句且无事务，HTTP 线程与主线程并发会丢 `wrong_count` / `ease` | 单条 UPSERT 或包事务 |
| A12 | P2 | `LocalStore.kt:329` | `if (...) defaults.put("holidayMode","sunday").put("quizSubjects",[]).put("quizLevels",[])`：链式 `put` 落在 if 体内，`holidayMode` 非法时会连带清空家长的科目/年级筛选 | 拆成独立语句，前置校验 |
| A13 | P2 | `DeviceBridge.kt:72`、`GateOverlay.kt:150` | "回桌面"只判断 `remainingSeconds`（答题奖励余额），不计每日免费额度 `free_quota_ms`：免费时长内会被误拦 | 统一用"奖励余额 + 免费额度"的总剩余 |
| A14 | P2 | `AndroidManifest.xml:129-131` + `BootReceiver.kt:31` | `SCREEN_ON` / `USER_PRESENT` 只能动态注册，`CONNECTIVITY_CHANGE` 对 targetSdk≥24 的 manifest 注册也收不到 —— 这条"被杀后快速拉起"的分支实际不生效 | 在 `GateService.onCreate` 动态注册、`onDestroy` 反注册 |
| A15 | P2 | `LearningEngine.kt:1271 行` | God class：时段/额度/挑战/错题/SRS/JSON 混在一起；直接依赖 `Calendar`、`SystemClock`、`Settings.Global`，无法 JVM 单测 | 抽 `LearningCore`（纯 Kotlin，注入 `Clock`） |
| A16 | P3 | `GateService.kt:312` | `onDestroy` 无条件 5s 重启，启动即崩会形成重启死循环 | 指数退避 + 崩溃计数 |

### B. 性能与数据

| ID | 等级 | 位置 | 问题 | 建议 |
|---|---|---|---|---|
| B1 | P1 | `GateService.kt:38-53` | 每秒在主线程调 `status()`：约 15 次 kv/SQLite 查询 + 配置 JSON 归一化 + UsageStats；并每秒写 2 行 kv | 迁到 HandlerThread；config/kv 内存缓存 + 版本失效；用量内存累加 5–10s 落盘 |
| B2 | P2 | `LocalStore` events 表 | 有 `idx_events_ts` 但无 TTL；`stats()` / `historyDays()` 每次全量解析 JSON | `(type, ts)` 复合索引 + 日汇总表 + 90 天保留 |
| B3 | P2 | `LocalStore.kt:708` | 删题 / 整库替换不清 `question_progress`、`wrong_questions`，产生孤儿行，`pendingWrongCount` 虚高 | 级联删除，或定时 `DELETE ... WHERE qid NOT IN (SELECT id FROM questions)` |
| B4 | P2 | `GateService.kt:271` | `exempt()` 每秒 `resolveActivity`（:243 已有缓存却没用） | 统一走缓存 + 常量集合 |
| B5 | P2 | `Diag.kt:32` | 每条日志 `appendText` 开关文件，每次 `rotate()` 都 stat | 缓冲 writer + 定时 flush |
| B6 | P2 | `parent-ui` bundle | 主 chunk 1.4 MB；`read-excel-file` / `write-excel-file` 未拆分 | 增加 excel 分组 + 对话框内 `await import()` |
| B7 | P3 | `app/web` | `qrcode.min.js`（56 KB）同步加载但只在配对页用；`WebShell.kt:39` 用 `LOAD_NO_CACHE`，每次进入重下 ~470 KB | 按需加载；改 `LOAD_DEFAULT` + 资源版本化 |
| B8 | P1 | `parent-ui/src/RemotePage.tsx:10-12` | 用 `?raw` 把 `@tabler/core` 整份 CSS（约 774 KB，占主包 54%）打进 JS，运行时 `<style>` 注入，并用 `@scope` 包住；`@scope` 需 Chrome 118+，旧浏览器整段失效 → 首页裸样式 | 只引实际用到的组件样式（或独立精简 CSS），不要 `?raw` 整包；`@scope` 改成前缀类名 |

### C. 安全与隐私

| ID | 等级 | 位置 | 问题 | 建议 |
|---|---|---|---|---|
| C1 | **P0** | `app/web/assets/js/analytics.js:14-15`、`admin/assets/analytics.js` | GA4（`G-561826488`）与 Clarity（`z7790sezw1`）默认 `enabled:true`、ID 写死；Clarity 属会话回放类，可能采集页面文本与点击轨迹（未配脱敏）；两域名在国内多数网络不可达，请求会挂起 | 默认关闭 + 首次明示询问；或直接移除，只留 Bugly |
| C2 | **P0** | `parent-ui/src/main.tsx:63,72,78` | "同意上传崩溃日志"是死代码（`crashReports` 从未提交）；协议/隐私弹窗内容为"正式条款待接入" | 接通同意 → `/api/device/bugly`，或删除勾选；上线前换真实条款 |
| C3 | **P0** | `LanServer.kt:114-127` + `AdminAuth.kt:56-63` | 管理面全程明文 HTTP：密码在 body、令牌在头；`X-Admin-Key` 每请求传密码原文；记住登录 30 天且不绑设备 | 配对换短期 token（不必上 TLS）；删 `X-Admin-Key`；remember 默认关 |
| C4 | P1 | `LanServer.kt:93-95,542` | body 在鉴权前按 `Content-Length` 直接分配（上限 4 MB），6 个线程即可让电视 OOM；`readBody` 截断后仍当合法 body | 先鉴权、上限 256 KB、校验实读长度 |
| C5 | P1 | `LanServer.kt:76,86-92,526` | `readLine` 无行/头上限；`soTimeout` 是每次 read 而非总时限；固定线程池 + 无界队列、accept 不限并发 | 行/头 ≤ 8 KB、头数 50、总 deadline、连接信号量 |
| C6 | P1 | `LanServer.kt:98,510-513` | `ACAO:*` + `Allow-Private-Network:true` + 不校验 Origin：面板与 API 同源，本不需要 CORS | 删除三项 CORS 头；跨源需求走白名单 |
| C7 | P2 | `LanServer.kt:122` + `AdminAuth.kt:38,44-46` | 失败计数是全局的：同网任何人连错 5 次即可把家长锁 60s，且可无限重复 | 按 IP 计数 + 失败审计 |
| C8 | P1 | `AdminAuth.kt:31-32` + `IntegrationAuth.kt:80-86` | 改密码不吊销集成令牌；集成限流"先扣后验"，伪造 `sotv_` 前缀即可耗尽额度让 Home Assistant 全 429 | 改密一并吊销；verify 通过后再计费 |
| C9 | P1 | `ApkInstaller.kt:112` + `Pgyer.kt:60` | SHA-256 只在下载源提供时才校验（蒲公英响应多数不带），缺省即不校验；重定向不限 scheme/host；下载无大小上限 | 固定 CDN 域 + 内置 hash + 下载上限 + 安装前复验 |
| C10 | P2 | `LanServer.kt:145-155` | `/api/hello` 免鉴权，返回设备名、版本、题量、内网 IP（配对页需要，但也等于向整个局域网公示设备存在与规模） | 只留 `version` + `needsToken`；名称/IP 由面板登录后取 |
| C11 | P2 | `AndroidManifest.xml:34` | 全局 `usesCleartextTraffic="true"` | `network_security_config` 只放行 `127.0.0.1` / 局域网段 |
| C12 | P2 | `GradingService.kt:79` | AI API Key 明文存 SQLite `kv` 表 | 至少文档化；引入 AndroidX 后可换 Keystore 加密 |
| C13 | P2 | `DeviceBridge.kt:125` | `installUpdate(url,…)` 接受 JS 传入任意 URL 下载安装；页面无 CSP | 改无参 `installCachedUpdate()`；加 CSP |
| C14 | P2 | `THIRD_PARTY_NOTICES.md` | 未列 Bugly、GA、Clarity | 补齐第三方清单 |

### D. 前端（孩子端 + 家长端）

| ID | 等级 | 位置 | 问题 | 建议 |
|---|---|---|---|---|
| D1 | P1 | `tv.css:864` | `.tier-grid{display:-webkit-grid;display:grid}`：`-webkit-grid` 非法值，`grid` 要 Chrome 57+；Android 5–7 电视（Chrome 37–53）上首页档位卡片退化为纵向流 | 改 flex + `width:calc(20% - gap)` |
| D2 | P1 | `tv.css:126,423,866,879` | flex `gap` 要 Chrome 84+，老内核上按钮/卡片零间距、点按区粘连 | 用子元素 `margin` 实现间距 |
| D3 | P1 | `app.js:513` | `window.SOTV_MATH(...)` 未判空（301/469/622 都有）；且 `app/web` 源目录不含 `math.js` 与 KaTeX（靠 Gradle 从 `shared/` 注入），直开页面必抛错并中断 `focusDefault()` | 补判空；把 `shared/math.js` 纳入源目录 |
| D4 | P1 | `app.js:872` | `JSON.parse(info)` 无 try/catch，`deviceInfo()` 返空串即中断启动，页面永久"加载中…" | 加 try/catch + 兜底 |
| D5 | P1 | `tv.css:712-829` | 移动端主题全部依赖 `var(--m-*)`（Chrome 49+），`tv-device` 类未及时加上时整页无色 | 每条规则先写静态色，再用 `var()` 覆盖 |
| D6 | P2 | `tv.css:19,95,106` | `body{overflow:hidden}` + `#stage` 固定高 + `.quiz-wrap{height:100%}`：超长题干/6 选项靠 `.question.long` 缩字号兜底，再长就被裁且不能滚，焦点可停在屏外 | `.quiz-wrap` 加 `overflow-y:auto` |
| D7 | P2 | `app.js` 11 处 `innerHTML` | 文字已转义，但档位数字与服务端消息直拼；题干/解析来自家长导入与 AI 生成 | 统一 `el()` / DOM API 组装 |
| D8 | P2 | `app.js:403-408` | 一次渲染 200 张错题卡再全量 KaTeX，老内核卡数秒 | 分页 20 条 + 增量渲染 |
| D9 | P2 | `app.js:870-914` | 1s 轮询：每秒 XHR + JSON + 重写多处文本 | 降到 2–5s，值变才写 DOM |
| D10 | P2 | `app.js:929` | `SOTV_RESUME` 无条件 `route()`，从原生输入框/更新弹窗返回就重开题，草稿只按 nonce 保留，已输入内容丢失 | 有未提交 round 时只 `loadState()` |
| D11 | P2 | `parent-ui/src` | 代码被压成超长单行（`main.tsx` 116 行 / 18.7 KB，`QuestionBank.tsx` 36.4 KB），无 Prettier/ESLint，`strict:false`，`any` 普遍 | 引入 prettier + eslint + `strict:true`（只对新改文件生效） |
| D12 | P3 | `tv.css` | 浅色主题在 4 处重复声明互相覆盖；`vw`/`px` 混用；`font-weight:800` 在无中文字体的 TV 上靠合成 | 令牌收敛到一处；字重 600–700 |
| D13 | P3 | `math.js:20,27` | KaTeX 加载失败后 `loading` 永不复位、队列无上限 | 超时复位并清队列 |
| D14 | P1 | `parent-ui/src/RulesPage.tsx:23-24,34,75`、`GradingPage.tsx:19,37` | 表单初值来自 `{...defaults, ...state.config}`，但保存按钮只判 `isPending`：`/api/state` 未返回或失败时点"保存规则"，会用默认值覆盖设备上的真实规则 | 数据就绪前禁用保存（`!state` 即 disabled），或用骨架屏 |
| D15 | P2 | `parent-ui/src/QuestionBank.tsx:28` + `LocalStore.kt:499` | `/api/questions` 没传 `sort`，服务端默认 `RANDOM()`：每次 refetch 顺序都变，翻页/勾选/对比会漂移 | 请求固定 `sort=oldest`（或客户端稳定排序） |
| D16 | P2 | `parent-ui/src/BankExportDialog.tsx:46-56,73,77` | `includeId` / `includeAnswers` 只作用于 JSON 分支；CSV / XLSX 仍导出全部 ID 与答案 | CSV/XLSX 也先走 `exportItems()`，或对不支持的格式禁用这两个开关 |

### E. 工程化与发布

| ID | 等级 | 位置 | 问题 | 建议 |
|---|---|---|---|---|
| E1 | P1 | `app/native/` | 无 `gradlew` / `gradle/wrapper`，BUILD.md 让用本机 `gradle` | 生成 Wrapper 8.13 并固定 |
| E2 | P1 | `app/build.gradle.kts:70` | `lint { abortOnError = false }`，唯一静态检查被关 | 改 `true`，CI 跑 `lint{Tv,Mobile}Release` |
| E3 | P1 | 仓库根 | 无 `.github/workflows`，无 CI | 最小 CI：node 测试 + `tsc` + `assembleDebug` + `lint` + APK 体积上限 |
| E4 | P1 | `admin/` | 预构建产物入库、Android 直接使用，无"产物与源码一致"校验 | CI 重跑面板构建并比对 hash |
| E5 | P1 | `Updater.kt:18,107,126,195` | 更新已改"只走蒲公英"，但 GitHub/镜像/`update.json` 解析、`saveSettings` 全成死代码（约 120 行）；`DevicePanel.tsx:28,37` 也留着不可达的"更新来源" | 删干净，或恢复多源（二选一） |
| E6 | P2 | 版本号 | 散落 5 处：`build.gradle.kts`、`docs/update.md`（0.2.0）、`README`（截图 v0.3.0）、`LLM.md`（0.3.10）、`dev-preview.ts`（0.3.10）；无 CHANGELOG | 单一来源 + 生成脚本 |
| E7 | P2 | 仓库资源 | KaTeX 5 份、截图 2 套（根目录与 `v0.3.0/` 完全相同）、`analytics.js` 2 份、`math.js` 3 份 | 保留 `shared/` 一份，其余构建生成 |
| E8 | P2 | 测试 | Android 侧 0 测试；前端仅 2 个 node 断言脚本 | 先给 `LearningCore` 补单测，再补面板纯函数测试 |

### F. 文档

| ID | 等级 | 位置 | 问题 | 建议 |
|---|---|---|---|---|
| F1 | P1 | `docs/update.md` | 整篇仍描述 GitHub API + `update.json` + 镜像 + SHA-256，实现已是蒲公英单源 | 按实现重写 |
| F2 | P2 | `README.en.md` | 比中文版少挑战模式、节假日、管控能力等大段内容 | 明确"中文为主、英文摘要"，或补全 |
| F3 | P3 | `docs/README.md` | 只索引部分文档，缺 gameplay / features / ai-api 入口 | 补索引 |

---

## 3. 方案

### 3.0 约束（方案前提）

1. **离线优先、零自建云**：不引入账号体系，不上报孩子数据。
2. **保持 Kotlin 零第三方依赖**：不引入 Room / Hilt / Compose / WorkManager。
3. **保持孩子端 ES5 + 手写 CSS**：老电视 WebView 是硬约束。
4. **单人可维护**：新增抽象必须有测试或排障收益。
5. **向后兼容**：SQLite 迁移与配置迁移必须在旧数据上平滑升级。

### 3.1 S0 · 止血（3–4 天）

| 事项 | 覆盖 ID | 具体动作 | 验收 |
|---|---|---|---|
| 埋点与同意 | C1, C2 | `analytics.js` 默认关闭；登录页同意接通或删除；协议文本落地 | 全新安装抓包 0 第三方请求 |
| 可利用漏洞 | C3, C4, C5, C6, C7, C10 | 去 `X-Admin-Key`；先鉴权再读 body（≤256 KB）；行/头上限 + 总 deadline；删 CORS 三项；按 IP 计失败；收敛 `/api/hello` | 局域网扫描工具下无信息泄漏；跨源请求失败；并发 50 不 OOM |
| 孩子端 3 个"打不开/答不了" | D1, D3, D4 | grid 改 flex；`SOTV_MATH` 判空；`JSON.parse` 保护 | Android 5 / 7 / 9 三档手测 |
| 死代码与文档 | E5, F1 | 删 `Updater` 的 GitHub/镜像分支、`saveSettings`、面板更新来源状态、`make-update-manifest.mjs`；重写 `docs/update.md` | 无引用残留，面板仍可检查更新 |
| 构建可复现 | E1, E2 | 生成 Wrapper；`abortOnError=true` | 干净机器 `./gradlew assembleTvDebug` 成功 |

### 3.2 S1 · 正确性修复（4–6 天）

按"孩子能感知 / 家长会投诉"排序，全部是小改动、可逐条验证：

| 事项 | 覆盖 ID | 具体动作 | 验收 |
|---|---|---|---|
| 计时与额度 | A1, A2, A3, A8 | 单调时钟锚点 + 跳变冻结；免费额度不短路；奖励按上限裁剪；boot 计数兜底 | 改时间不加时长；`allow` 模式下免费额度不再全天放行 |
| 挑战记账 | A4, A5, A6 | 开始即计次（或放弃也计）；只有基础题加池 + 池上限；抽题统一 due 优先 | 放弃 3 次后第 4 次被拦；加练池有上限 |
| 状态容错 | A7 | `active_round` 加版本号，解析失败即丢弃 | 手工写入脏 JSON 后管控仍正常 |
| 数据安全 | A10, A11, B3, D14 | 备份分页 + 恢复校验；UPSERT/事务；孤儿清理；数据未就绪时禁用保存 | 6000 题时备份/恢复条数一致；断网打开规则页无法覆盖设备规则 |
| 误拦修正 | A13, A14 | "回桌面"看总剩余；`GateService` 动态注册屏幕/网络广播 | 免费时长内可正常回桌面；亮屏后服务被拉起 |

### 3.3 S2 · 可测性重构（8–10 天，建议单独发一个版本）

目标：把"最不能错、又最难验证"的逻辑变成可单测的纯函数。

```
现状  LearningEngine(store) ──直接调用──► Calendar / SystemClock / Settings.Global / JSONObject
目标  LearningCore(Clock, Snapshot)      ← 纯 Kotlin，JVM 可测
      StoreConfigGateway ──► LocalStore   （Android）
      GateService / LanServer ──► LearningCore（只传快照，不碰 Android API）
```

| 事项 | 覆盖 ID | 动作 | 验收 |
|---|---|---|---|
| 抽 core | A15 | 判定表、扣减、`nextAvailable`、挑战计数、加练池、SRS 间隔搬进纯函数；`Clock` 注入 | `LearningCore` 单测 ≥ 60%，含跨天/跨周/跨午夜/时钟跳变 |
| 状态快照 | A15, B1 | `status()` 返回不可变 `Snapshot`；tick 与 HTTP 读同一快照，读多写少 | 面板 10 并发时 tick 抖动 < 50 ms |
| 配置 schema | — | `configVersion` + 迁移链 + 写入校验，去掉隐式"顺手纠正" | 旧版配置样本全部可迁移 |
| 拆 Store / Server | — | `ConfigStore` / `QuestionRepository` / `StatsRepository`；`LanServer` 只留协议与路由表 | 单文件 ≤ 400 行，路由可枚举 |
| tick 降载 | B1 | 迁 HandlerThread；config/kv 缓存；用量 5–10s 落盘 | 电视待机 CPU ≤ 1% |

> 这一步改动面最大。建议版本号单开（如 0.3.27）只做重构、不带新功能，方便回滚。

### 3.4 S3 · 性能与体积（5–7 天）

| 事项 | 覆盖 ID | 动作 | 预期 |
|---|---|---|---|
| APK 瘦身 | — | 开 R8 + `shrinkResources`（补 keep：`JavascriptInterface`、Bugly、`JSONObject` 反射点）；KaTeX 合并为一份；`abiFilters` 去 x86 | 2.78 MB → 1.8–2.0 MB |
| 面板首屏 | B6, B8 | excel 库懒加载；Tabler CSS 换成精简子集；charts 再拆；首屏只拉必要接口 | 首屏 JS ≤ 700 KB，旧浏览器样式正常 |
| 孩子端渲染 | D6, D8, D9 | 长题干可滚；错题分页；轮询降频 | 错题页不再卡 2–3 秒 |
| 数据保留 | B2 | events 90 天 TTL + 复合索引 | `/api/history` 半年后不变慢 |
| 日志与缓存 | B5, B7 | 缓冲日志；`LOAD_DEFAULT` + 资源版本化 | 二次进入少下 ~470 KB |

### 3.5 S4 · 工程化与发布（3–4 天，可与 S2 并行）

| 事项 | 覆盖 ID | 动作 |
|---|---|---|
| CI | E3, E4 | `npm ci && npm run test && npm run build` → `tsc --noEmit`；`./gradlew lint assemble{Tv,Mobile}Release`；APK 体积门禁；`admin/` 产物 hash 比对 |
| 版本单源 | E6 | `build.gradle.kts` 为唯一来源，脚本生成清单/文档占位 |
| 资源去重 | E7 | KaTeX、截图、`analytics.js`、`math.js` 各留一份 |
| 发布脚本 | — | 一条命令：改版本 → 构建双包 → 生成清单 → 上传蒲公英 → 打 tag → 写 CHANGELOG |
| 测试 | E8 | `LearningCore` 单测进 CI；面板纯函数测试补到导入/导出 |

### 3.6 不建议做的事

- ❌ 把 `admin/` 改回"不入库、构建时生成"：作者需要"克隆即可打包"，保留但加校验更合适。
- ❌ 引入 Room / Compose / Hilt 重写安卓端：收益是开发体验，成本是体积、API 21 兼容和一次高风险重写。
- ❌ 给孩子端换框架或上 TS 构建：老 WebView 兼容与"改完就能跑"更重要。
- ❌ 增加云端同步 / 账号体系：违背定位，且引入隐私责任。
- ❌ 全量格式化面板代码一次性提交：会产生无法 review 的 diff，只格式化新改文件。

---

## 4. 排期与优先级

| 阶段 | 内容 | 工作量 | 依赖 | 风险 |
|---|---|---|---|---|
| S0 | 合规 + 可利用漏洞 + 前端可用性 + Wrapper/lint | 3–4 天 | 无 | 低 |
| S1 | 计时/记账/数据正确性修复 | 4–6 天 | S0 | 中（改核心逻辑，逐条验证） |
| S2 | LearningCore 抽取 + 单测 + 配置 schema + 拆 Store/Server | 8–10 天 | S1 | 中高（靠单测兜底） |
| S3 | 瘦身 + tick 降载 + 前端渲染 | 5–7 天 | S2 | 中（R8 需回归升级链路） |
| S4 | CI + 产物校验 + 版本单源 + 发布脚本 | 3–4 天 | 可与 S2 并行 | 低 |

**只有 1 周**：S0 + S1 的 A1/A2/A4。
**只有 2 天**：S0 里的"埋点与同意" + "孩子端 3 个可用性" + Wrapper/lint。

---

## 5. 验收指标

| 维度 | 指标 | 当前 | 目标 |
|---|---|---|---|
| 体积 | Release APK（TV） | ~2.8 MB（debug 口径） | ≤ 2.0 MB |
| 体积 | `assets/admin` 主 chunk | 1.4 MB | ≤ 700 KB |
| 能耗 | 待机态 GateService CPU（`adb shell top -n 1`） | 未测 | ≤ 1% |
| 响应 | `/api/state` 在 tick 期间 P95 | 未测 | ≤ 200 ms |
| 正确性 | `LearningCore` 单测覆盖 / 用例 | 0 | ≥ 60% / ≥ 40 例 |
| 稳定 | 首次安装题库初始化成功率 | 无埋点 | 100% 且失败可见 |
| 工程 | 干净环境 `./gradlew assembleTvRelease` | 需本机 gradle | 一条命令成功 |
| 合规 | 未同意时第三方请求数 | GA + Clarity + Bugly | 0 |

---

## 6. 需要你拍板

1. **GA4 / Clarity 怎么处理？** 默认关闭 + 首次询问（推荐），还是直接移除？——决定 S0 是 2 小时还是 1 天。
2. **管理面加固到哪一步？** 只删 `X-Admin-Key` + 配对 token（便宜、能挡住"捅穿"），还是上 TLS（自签证书在浏览器端体验差，不推荐）。
3. **是否接受"0.3.27 只做重构、不带新功能"？** 这是 S2 安全落地的前提。
4. **更新策略最终走哪条？** 蒲公英单源（现状）还是 GitHub + 镜像多源（文档描述）？只能留一个。
5. **`admin/` 继续入库 + CI 校验（推荐），还是改为发布时构建？**
6. **确认后由我直接落地 S0 吗？** 还是先只出方案？

---

## 附录 A · 度量方法（可复现）

```powershell
# APK 分块体积
Add-Type -AssemblyName System.IO.Compression.FileSystem
$z=[System.IO.Compression.ZipFile]::OpenRead("<apk>")
$z.Entries | Group-Object { ($_.FullName -split '/')[0] } | ForEach-Object {
  [pscustomobject]@{ 区块=$_.Name; 解压KB=[math]::Round((($_.Group|Measure-Object Length -Sum).Sum)/1KB) }
}
```

- 代码规模：按目录统计行数（排除 `build/`、`node_modules/`）。
- 重复文件：按 MD5 分组，找出 KaTeX、截图、`questions.json` 的多份副本。
- 兼容性：对 `app.js` 检索 `=>`、`let`、`const`、`Promise`、`fetch`、模板串；对 `tv.css` 检索 `gap:`、`grid`、`var(--`。

## 附录 B · 本次未覆盖

- 真机行为（各厂商电视的开机自启、悬浮窗、无障碍保活）——只能在设备上验证。
- 无障碍服务的事件过滤策略与功耗细项。
- 题库内容质量（1000 题的正确性与难度分布）。
- 蒲公英 / Bugly / GA / Clarity 的服务端配置与合规文本。
