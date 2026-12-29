# 开发文档

本机运行的抖音账户管理工具：管理作品、点赞、收藏、关注与粉丝，并按条件清理关注列表。双击启动文件，在浏览器中使用。支持 Windows x64、Windows arm64、macOS arm64。

标注“待核实”的内容没有真实样本或没有实际调用过，对应任务里先核实再定稿。

## 1. 技术方案

| 部分 | 选型 |
| --- | --- |
| 后端 | Node 24（最低 22.13），零第三方依赖：`node:http`、`node:sqlite`、内置 `WebSocket`（连接 CDP） |
| 前端 | Vue 3 + Vue Router + Vite，图标用 `@lucide/vue`，样式手写，不用组件库 |
| 进度推送 | SSE |
| 数据目录 | Windows `%LOCALAPPDATA%\douyin-manager`，macOS `~/Library/Application Support/douyin-manager`，可用环境变量 `DM_DATA_DIR` 覆盖。内含 `app.db` 与 `profiles/<账号ID>/`；更新程序不影响数据 |
| 启动 | `start.bat`、`start.command` 运行 `node server/index.js --open`，监听成功后打开默认浏览器；端口已被本工具占用时直接打开已有页面 |

```
server/  index.js 入口与路由   db.js 表与查询     browser.js 浏览器连接
         douyin.js 抖音接口    jobs.js 任务队列   sync.js 列表同步
         clean.js 清理条件
         stance.js 性别对立言论识别（前后端共用）
web/     src/styles/ 设计变量与动画   src/components/ 公共组件
         src/pages/ 页面              src/api.js 请求与 SSE
```

## 2. 登录态

2026-12-29 在本机实测：

| 方案 | 结果 |
| --- | --- |
| 读取常用浏览器的 Cookie 文件 | 不采用。运行时文件被锁，内容有 App-Bound 加密 |
| 无头浏览器 | 不可用，进入“验证码中间页” |
| 连接常用 Chrome | **可用**，直接复用已有登录 |
| 工具独立的有头 Chrome 配置 | 页面与公开接口**可用**，最小化启动也正常；扫码登录、免扫码重启和全部读取已实测 |

两种方式都支持，拿到浏览器连接后走同一套代码：

- **独立配置（默认）**：以 `--user-data-dir=<数据目录>/profiles/<ID> --remote-debugging-port=<端口>` 启动，首次扫码，之后自动最小化启动并保持登录，不需要调试开关或授权。登录失效时弹出窗口重新扫码。
- **常用 Chrome（可选）**：用户在 `chrome://inspect/#remote-debugging` 打开开关，工具从 Chrome 用户目录（Windows `%LOCALAPPDATA%\Google\Chrome\User Data`，macOS `~/Library/Application Support/Google/Chrome`）的 `DevToolsActivePort` 读出端口与路径，连接 `ws://127.0.0.1:<端口><路径>`，用户在 Chrome 中点“允许”。每次启动工具都要重新允许一次，连接期间不再询问。工具只操作自己新建的抖音标签页，不枚举、不读取其他标签页，断开时关闭自己的标签页。

添加账号时始终默认“扫码登录”（独立配置）；“使用常用 Chrome”作为次要选项，选择后才显示开关的打开方法。界面写明：调试开关打开期间，经允许的本机程序可以控制整个 Chrome，不用时应关闭。

重连：`DevToolsActivePort` 中的地址含浏览器随机标识，能连上即为同一浏览器，直接接入；连不上视为残留文件，重新启动。移除账号时删除其独立配置目录。

请求域名：抖音页面会把部分账号的列表与资料请求转到 `www-hj.douyin.com`，“自己的资料”仍走 `www.douyin.com`。页内请求须允许跨域并带上登录信息，限定同源会使这些账号能连接但读取全部失败。

登录判断：`/aweme/v1/web/user/profile/self/` 返回 `user.sec_uid` 为已登录，`status_code` 8 为未登录。

Chrome 按各平台的标准安装位置查找，Windows 找不到时用 Edge，也可在设置中指定。以上实测都在 Windows x64 上进行，其他平台未实机验证。

## 3. 抖音接口

所有请求都在抖音标签页内用 `fetch` 发出，签名参数由页面自己的脚本补上，不逆向、不伪造。公共参数：`device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1&version_code=170400&version_name=17.4.0&platform=PC`。POST 用表单编码。每次请求前都要确认页面已加载完且安全脚本就绪（`window.bdms` 存在、页面自己已发出带 `a_bogus` 的请求）；实测在此之前写入会返回异常，随后登录失效。读取返回空响应时等待 1.5 秒重试，最多 3 次。

### 3.1 读取

路径省略前缀 `/aweme/v1/web`。

| 数据 | 接口 | 分页与说明 | 状态 |
| --- | --- | --- | --- |
| 自己的资料 | `GET /user/profile/self/` | | 已实测 |
| 作品 | `GET /aweme/post/` | `sec_user_id, max_cursor, count` | 已实测 |
| 点赞 | `GET /aweme/favorite/` | `sec_user_id, max_cursor, min_cursor=0, count` | 已实测 |
| 收藏 | `POST /aweme/listcollection/` | `cursor, count`；返回 `invalid_item_count` | 已实测 |
| 收藏夹 | `GET /collects/list/` | `cursor, count`；`status`：1 公开，0 私密 | 已实测 |
| 收藏夹内作品 | `GET /collects/video/list/` | `collects_id, cursor, count` | 已实测 |
| 稍后再看 | `GET /watchlater/list/` | `offset, list_type=0, operate_type=0` | 已实测 |
| 关注 | `GET /user/following/list/` | `user_id, sec_user_id, count=20, is_top=1, source_type=1, max_time`；首页 `max_time=0`，之后取上页 `min_time`。**每页都用 `source_type=1`**，首页用 4 会使第 2 页与第 1 页完全重复。每页实际返回可能少于 20，合并数会少于资料页关注数（平台隐藏了部分用户） | 翻页到底已实测 |
| 粉丝 | `GET /user/follower/list/` | 同上，不带 `is_top` | 翻页已实测 |
| 他人资料 | `GET /user/profile/other/` | `sec_user_id` | 已实测 |

### 3.2 写入

参数取自抖音网页端脚本，“已实测”为 2026-12-29 用真实账号调用成功并还原。

| 操作 | 接口（均为 POST） | 参数 | 状态 |
| --- | --- | --- | --- |
| 取关 / 关注 | `/commit/follow/user/` | `user_id, type`：0 取关，1 关注；返回新的 `follow_status` | 已实测 |
| 批量取消点赞 | `/cancel/item/digg/multi/` | `aweme_ids` 逗号分隔，`item_type_map`：JSON `{作品ID: 类型}`，普通视频为 0 | 已实测 |
| 批量取消收藏 | `/aweme/cancel/collect/multi/` | `aweme_ids`，`aweme_type_map`：同上 | 已实测 |
| 移动到收藏夹 | `/collects/video/move/` | 放在**查询串**，请求体为空：`item_ids` 重复传多个，`item_type=2, to_collects_id, collects_name, update_collects_sort=true` | 已实测 |
| 新建收藏夹 | `/collects/maintain/` | 放在**查询串**：`version_code=230000, version_name=23.0.0, action=1, collects_name, secret`；返回 `collects_info.collects_id_str` | 已实测 |
| 删除收藏夹 | 同上 | `action=2, collects_id` | 已实测 |
| 收藏夹改名、改可见范围 | 同上 | `action=0, collects_id, collects_name, secret` | 公开改私密已实测；改名和私密改公开在刚新建的收藏夹上返回 3002184“操作失败”，请求与网页端脚本一致，照常发送并显示平台返回的原因 |
| 移出稍后再看 | `/watchlater/remove/` | 请求体为 JSON 字符串，请求头仍用表单类型：`remove_item_ids` 数组，`remove_type=0` | 已实测 |
| 批量删除作品、改可见范围 | `/aweme/delete/multi/` | `aweme_ids`，`action_type`：0 删除，1 公开，2 私密，3 好友可见 | 与网页端脚本一致；未实测，账号没有作品 |
| 移除粉丝 | `/remove/follower/` | `sec_user_id` | 与网页端脚本一致；未实测，账号没有粉丝 |

批量接口每次最多 50 条，返回的 `fatal_ids` 记为失败项。

### 3.3 错误码

8 未登录，9 账号被封禁，3170 用户不存在，3009008 收藏太快，3009007 收藏受限，3009006 名称含敏感词，2096 对方列表不可见。另据同类开源项目记录，读取过快时会返回 HTTP 444 或 502。

## 4. 功能

所有列表都支持：搜索、筛选、排序、单选、多选、全选当前筛选结果、导出 CSV。

| 页面 | 内容 |
| --- | --- |
| 总览 | 账号卡片、各列表数量、关注健康度（正常、停更、零作品、异常）、最近任务、快捷入口 |
| 作品 | 按可见范围、类型、时间筛选，按播放、点赞、评论排序；批量删除、改可见范围、下载备份 |
| 点赞 | 按作者、关键词、时间筛选；批量取消点赞 |
| 收藏 | 收藏夹与其中内容；新建、改名、删除收藏夹，批量移动、批量取消收藏，一键清理失效内容 |
| 稍后再看 | 列表与批量移出 |
| 关注 | 按互关、认证、作品数、粉丝数、最近更新筛选；批量取关、加入白名单 |
| 清理关注 | 见 §5 |
| 粉丝 | 筛选未回关的粉丝；批量回关、移除粉丝 |
| 任务中心 | 进度、暂停、继续、取消、逐条结果、重试失败项；取关记录可重新关注 |
| 设置 | 账号与连接方式、操作间隔、每日上限、关键词库、白名单、主题 |

**用户详情**：在任何出现用户的地方点击头像展开。显示头像、简介、数据、账号状态、命中的清理条件和作品网格，点作品可直接播放，底部有“取关”“加入白名单”“在抖音打开”。列表位置与勾选保持不变，可用上下键切换到前后一个用户。

下载只针对自己的作品。封面和视频地址会过期，打开时重新获取。已实测：封面可直接加载；视频取 `play_addr.url_list` 中域名为 `www.douyin.com` 的一条，可直接播放，其余 CDN 地址返回 403。页面保留 `no-referrer`。

## 5. 清理关注

### 5.1 条件

每条独立勾选，可单选或多选。默认满足任一条件即列入，可切换为同时满足。

| 条件 | 判断方式 | 额外请求 |
| --- | --- | --- |
| 有性别对立或排斥男性的言论 | 按语义给昵称、简介和近期作品标题打分，见 5.1.1；灵敏度三档，可加补充词 | 无 / 作品 |
| 没有发布过作品 | 主页 `aweme_count` 为 0。关注列表里的同名字段与主页不一致，不能用 | 资料 |
| 长期未更新 | 最新作品距今超过 N 天，默认 90，可改。取第一页 `create_time` 的最大值，避免被置顶作品误导；没有作品的归上一条 | 作品 |
| 账号被禁言 | 关注列表的 `ban_user_functions`、`punish_remind_info`、`special_state_info`，**待核实**；不可用时改为打开主页识别“已被禁言”提示条 | 无 / 主页 |
| 账号已注销 | `user_canceled`，或资料接口返回 3170 | 无 / 资料 |
| 账号被封禁 | 资料中 `is_ban`，或返回 9 | 资料 |
| 没有回关我 | `follower_status` 为 0 | 无 |
| 私密账号 | `secret` 为 1 | 无 |
| 企业或营销号 | 有企业认证，或开通商品橱窗 | 无 |
| 粉丝数低于 N | `follower_count` | 无 |
| 自定义关键词 | 匹配昵称或简介，规则同补充词 | 无 |

禁言没有真实样本，核实之前界面标“疑似”，默认不勾选。

**保护名单**优先于所有条件：白名单始终排除，“互相关注”默认排除、可关闭。

#### 5.1.1 性别对立识别

不比对固定短语，由 `stance.js` 在本机判断，不把内容发给第三方：

1. **还原写法**：去掉逐字夹入的符号，还原谐音（南的）、拼音（nan的）、繁体和 emoji（🚫男）。
2. **识别意思**：看“指向男性”与“驱赶、拒绝、贬低”是否在同一句里靠近出现，另计“只限女性”和对立话题用语。男装、男友、男团、男女等无关用法排除；表示反对此类言论的不算。
3. **打分**：相同说法只计一次，同类信号递减。达到阈值即命中：只找明显的 4.5、标准 3、尽量多找 1.5。昵称只写“普信男”一类视为自嘲，不计分。
4. **作品标题**：昵称和简介没命中时读取作品第一页，单条减半计分，至少两条才计入。可关闭。

依据：2026-12-29 用抖音搜索取得的 116 条公开简介，写明排斥男性的全部命中，健身、男性自嘲昵称无误判。样本来自定向搜索，不代表日常关注列表的准确率，因此命中后仍须审核。

补充词与自定义关键词忽略大小写、符号和变体写法，三字以上的词字间可夹一个字。不支持正则：回溯会让极短的文本卡死前后端。

### 5.2 流程

1. **选条件**：条件逐条勾选，带参数的展开设置，实时显示预计请求数与耗时。
2. **扫描**：先同步关注列表（24 小时内完整同步过则跳过，以 `list_syncs` 的时间为准；正在同步时只扫描已读到的人。`params.afterSync` 让扫描排队等关注完整同步一次，期间不占通道；`params.autoUnfollow` 在扫描结束后由后端直接为命中的人建取关任务，仍受白名单与互关保护，默认关闭且界面不记住；扫描途中可用 `PUT /api/jobs/:id` 打开或关闭，以结束时为准），再只对需要的用户请求资料与作品。结果边扫边出，可暂停；24 小时内查过的用户直接用缓存。请求失败的用户列入“未能判断”，不算命中。
3. **审核**：显示待取关用户的头像、昵称、分类标签和每个命中原因的直接证据。顶部标签页为“全部”加上本次勾选的每个条件，各带人数，点击只看该类；命中多个条件的人在各类中都出现。默认全部勾选，可逐个取消、移入白名单、点开看作品。

   | 原因 | 证据 |
   | --- | --- |
   | 性别对立、自定义关键词 | 昵称、简介或作品标题原文，高亮命中片段 |
   | 长期未更新 | 最后一个作品的发布日期、标题与距今天数，可点开 |
   | 没有作品、粉丝数低于 N | 作品数；粉丝数与阈值 |
   | 企业或营销号 | 认证名称、是否开通橱窗 |
   | 其余状态类 | 抖音返回的状态说明 |

   证据随扫描结果保存（条目快照的 `evidence`），与判断使用同一份数据。
4. **执行**：确认框写明人数、预计耗时和前几位用户，确认后进入任务队列。每一条取关前重新核对它仍在关注中；已封禁或注销的账号查不到资料，以本地关注列表为准，白名单与互关保护照常生效。

### 5.3 执行限制

抖音没有公布限额。下列默认值参考社区经验与同类开源项目的记录，都可在设置中修改：

| 操作 | 默认节奏 | 依据 |
| --- | --- | --- |
| 取关等写入 | 串行，间隔随机 3–6 秒，持续执行到完成；分批休息与每日上限为可选设置，默认关闭 | 间隔 3 秒以上来自社区经验 |
| 读取列表 | 逐页读，每页 20 条（点赞 50 条），间隔随机 1.5–3.5 秒 | 用户指定。实测关注列表 3 页并发、每秒 2 页时，读到第 476 页后被限流；随后逐页 1–2 秒读到第 68 页又被限流（可能是上次尚未完全解除）；1.5–3.5 秒未经完整实测 |
| 读取用户作品与资料 | 串行，间隔 1.5–3.5 秒，持续执行；定期休息为可选设置，默认关闭 | 约 55 次/分钟时，250–700 个账号触发限流 |

- **取关不并发**：单次请求只要约 0.4 秒，耗时几乎全在间隔上；并发只会提高瞬时频率，不能在同样的频率下更快。每个账号同一时间只运行一个写入任务，不同账号互不影响。
- **三条通道**：同一账号的同步、检查（扫描、下载）、操作（取关等写入）各走一条通道，互不等待，通道内逐个执行。读取限流只挡住自己那条通道；验证码、登录失效、写入受限挡住全部。
- **边同步边操作**：每读一页就和分页暂存在同一事务里加入列表，读完后再去掉没读到的旧记录并核对收藏夹归属。同步开始后在工具里操作过的对象记入 `list_writes`，以操作结果为准：取关的不会被后续页加回来，新关注的不会被删掉。同一列表的另一次同步先完成时，旧暂存作废、从头读。稍后再看和收藏夹按位置翻页，途中移除已读条目后，翻页位置相应前移，避免漏读。
- **读取列表不并发**：关注列表可以按 `offset` 跳页并发读，但会提高请求频率，按用户要求不采用。实测关注每页固定 20 条，点赞每页最多约 50 条。
- **限流表现**：关注列表被限流时返回 HTTP 200 和空内容，没有错误码；其他列表不受影响。读取连续 4 次为空即按限流处理。
- **同步进度**：开始时先取抖音给出的总量（收藏、稍后再看没有总量），每读一页推送一次条数，存入任务的 `progress`，暂停或重启后接着算。总览每项显示“已同步 / 抖音总量”。点同步先选择列表，可单选或多选，每项显示总量与预计用时：列表页预选当前列表，总览沿用上次的选择，首次不预选。
- 读取被限流时暂停 30 分钟再继续，进度保留；连续 3 次后需手动继续，恢复后又读了 50 次以上则重新计数。用户可在设置或任务上取消冷却（`POST /api/jobs/:id/skip-cooldown`）：原本会自动继续的立即继续，手动暂停的只解除冷却。
- **减少扫描请求**：抖音没有能批量返回作品数或最后更新时间的接口，只能逐人查。看得到作品的人不再为“没有作品”读资料；“同时满足”时关注列表已能排除的人不发请求。
- 写入时遇到验证码、未登录、操作频繁，立即暂停并提示用户处理，不自动重试。
- **人工验证**：平台会拦下请求，并在页面盖上 `#captcha_container` 弹层，通过后自动重放原请求。工具看到弹层即取消原请求（重放随之失效）、暂停该账号的任务并弹出浏览器窗口；用户完成后自动恢复连接、收起窗口，任务由用户点“继续”；任务中登录失效也按此恢复。写入只有在确认响应已到达且被拦下时才算未执行，否则按结果未知处理；新建收藏夹重复执行会多出一个，一律按结果未知。
- **登录绑定**：写入前核验身份时记下登录凭据的摘要，发送的同一刻再次比对，登录换人则不发送。摘要只在内存中比对。
- 删除作品、删除收藏夹不可恢复，需要在确认框输入数量才能执行。
- **提交前核对**：批量删除、取关、移除粉丝、取消点赞与收藏等操作，在弹出确认框前和提交前各按当前筛选重新读取完整名单；账号、筛选、选择有变化或有对象已不在名单中，就不提交，去掉对不上的并提示重新确认。清理页以扫描详情为名单，另排除已不在关注中、已加白名单和手动保留的人。
- 取关前把用户资料存入任务记录，之后可在任务中心重新关注。对方是私密账号时需重新申请。

## 6. 数据与接口

### 6.1 数据表

| 表 | 主要字段 |
| --- | --- |
| `accounts` | `id, mode(chrome/profile), uid, sec_uid, nickname, avatar, counts, last_sync_at` |
| `users` | `sec_uid, uid, nickname, avatar, signature, aweme_count, follower_count, verify, secret, canceled, banned, muted, last_post_at, checked_at` |
| `user_rel` | `account_id, kind(following/follower), sec_uid, mutual, whitelisted, pos` |
| `items` | `aweme_id, type, title, cover, author_sec_uid, author_name, created_at, duration, stats` |
| `item_rel` | `account_id, kind(work/like/collect/watchlater), aweme_id, folder_id, visibility, invalid, pos` |
| `folders` | `account_id, id, name, count` |
| `jobs` | `id, account_id, type, params, status, total, done, failed, created_at, finished_at` |
| `job_items` | `job_id, target_id, snapshot, status, message, done_at` |
| `list_revisions` / `list_writes` / `list_syncs` | 列表版本号 / 同步期间操作过的对象 / 最近一次完整同步时间 |
| `sync_pages` | 同步分页暂存，供中断后续读 |
| `settings` | `key, value` |

同步完整结束后才删除本地多余的关系，中途失败保留原数据。

### 6.2 本地接口

服务只监听 `127.0.0.1:5178`，并校验 `Host` 与 `Origin`，防止其他网页借浏览器发起取关或删除。返回 `{data}` 或 `{error}`。

| 接口 | 作用 |
| --- | --- |
| `GET/POST /api/accounts`，`DELETE /api/accounts/:id` | 账号列表、添加、移除 |
| `POST /api/accounts/:id/connect`、`/disconnect` | 连接、断开；未登录时弹出浏览器扫码 |
| `GET /api/overview?account=` | 总览 |
| `GET /api/items?account=&kind=&folder=&q=&sort=&offset=` | 作品、点赞、收藏、稍后再看；每页 60，核对完整名单时用 `limit` 一次读更多 |
| `GET /api/users?account=&kind=&q=&filter=&sort=&offset=` | 关注、粉丝；分页同上 |
| `GET /api/users/:sec_uid`、`/works?cursor=` | 用户详情与作品，实时获取 |
| `POST /api/whitelist` | 增删白名单 |
| `POST /api/folders` | 新建、改名、删除收藏夹 |
| `GET /api/export?kind=` | 导出 CSV |
| `POST /api/jobs` | 创建任务：`{account, type, targets, params}` |
| `POST /api/jobs/:id/pause`、`/resume`、`/cancel`、`/retry` | 控制任务 |
| `GET /api/jobs`、`/api/jobs/:id` | 任务列表与逐条结果 |
| `GET/PUT /api/settings` | 设置 |
| `GET /api/events` | SSE：`job`、`job-item`、`scan-hit`、`account` |

任务类型：`sync, scan, unfollow, follow, remove-follower, delete-work, set-visibility, unlike, uncollect, move-collect, remove-watchlater, download`。

任务状态：`queued, running, paused, done, canceled, failed`。服务重启后，运行中的任务变为 `paused`，由用户决定是否继续。

## 7. 界面

界面与交互形式原创。不照搬抖音、同类工具或后台模板的布局与样式。设计只依据本节。

### 7.1 概念：荧光笔与点阵

整理账号就像拿荧光笔在名单上做标记，全部界面围绕两个元素：

- **荧光笔**：选中、命中、当前位置都用同一种荧光色“划过”来表示。勾选用户时荧光从左向右划过这一行；简介命中的词用同样的笔触标出。
- **点阵**：每个关注的人是一个点，整个关注列表就是一片点阵。总览用它表示健康度，清理时命中的点亮起并聚到一侧，执行时逐个消失。点数多时用 canvas 绘制。

### 7.2 布局

没有左侧菜单，也没有顶部标签栏。最小支持 1024px 宽。

- **底部控制条**：悬浮居中，是唯一的常驻控件，依次为页面入口、账号头像、同步。它随状态变形：选中内容后变为已选数量与可用操作；有任务运行时外沿显示进度，点击向上展开任务面板。危险操作在最右侧，与其他操作隔开。
- **页面标题**：左上角的大号文字与数量，例如“关注 1,284”，数量随筛选变化。搜索与筛选写成一句可点击修改的话，例如“显示 *全部* 用户，按 *最近更新* 排列”，不用成排的下拉框。

| 页面 | 形式 |
| --- | --- |
| 总览 | 整屏点阵，按活跃、停更、零作品、异常分区；点击一个区域进入对应的关注筛选。四周放作品、点赞、收藏的数量 |
| 关注、粉丝 | 按最近更新分段的头像墙：本周、本月、三个月内、更久、没有作品。未扫描过的单独一段。可切换为紧凑列表 |
| 作品 | 按月份排开的横向胶片带，每月一条，高度随播放量变化 |
| 点赞、稍后再看 | 疏密可调的封面墙，悬停显示标题与作者 |
| 收藏 | 收藏夹是顶部一排叠放的封面，点开后封面摊开成墙；拖动作品到收藏夹即可移动，也可在控制条操作 |
| 清理关注 | 单页完成：左侧点阵，右侧条件。勾选条件时对应的点亮起，扫描结果实时聚拢；进入审核后点展开为带头像的名单 |
| 任务中心 | 竖向时间线，每个任务是一段，展开看逐条结果 |
| 设置 | 单列问答式分组，改动即保存 |

用户详情从被点击的头像原位放大展开，占右侧半屏，关闭时收回原处。

### 7.3 视觉

设计变量写在 `web/src/styles/tokens.css`，组件不写散落的颜色值。支持浅色、深色、跟随系统。

| 用途 | 浅色 | 深色 |
| --- | --- | --- |
| 底色 | `#EEF1EF` | `#121615` |
| 表面 | `#FBFCFB` | `#1B201F` |
| 文字 | `#17201E` | `#E8EDEB` |
| 次要文字 | `#5B6764` | `#94A09C` |
| 荧光 | `#D6F24A` | `#D6F24A` |
| 危险 | `#C03522` | `#FF7A66` |

- 荧光色只作底色，上面的文字固定用 `#17201E`；不用荧光色写字。除荧光与危险色外不加其他彩色，色彩留给头像与封面。不用抖音的红青配色、商标与图标。
- 层次靠三层底色、大小对比和留白，阴影只用于控制条与浮层，卡片不加边框和阴影。
- 标题 40px 粗体，正文 14px，辅助信息 12px；数字用等宽数字。字体用系统中文字体。
- 圆角：控件 8px，封面 6px，浮层与控制条 20px。间距以 4px 为单位。
- 文案只写操作与状态，不写教程和开发说明。

### 7.4 动画

除荧光笔划过用 `clip-path`、点阵用 canvas 外，只动画 `transform` 与 `opacity`。遵循 `prefers-reduced-motion`。

| 场景 | 效果 |
| --- | --- |
| 页面切换 | 标题与数量先换，内容淡入并上移 8px，220ms |
| 选中 | 荧光从左向右划过，160ms；取消时反向收回 |
| 点阵 | 分区、聚拢与消失时各点沿曲线移动，600ms，按位置错开 |
| 控制条 | 在导航、操作、任务三种状态间连续变形，280ms |
| 用户详情 | 头像从原位放大到详情位置，内容随后出现，320ms；关闭时收回 |
| 收藏夹 | 叠放的封面摊开与收拢，320ms |
| 列表移除 | 缩小淡出，其余项平滑补位 |
| 数字与进度 | 平滑递增 |
| 加载 | 与实际布局一致的占位图形 |

每个页面都处理：加载、空、错误、未登录、长文本、图片加载失败、深色。

## 8. 发版

工作流为 `.github/workflows/ci.yml`，规则在 `scripts/release.mjs`，打包在 `scripts/package.mjs`。只改文档不触发。

| 触发 | 结果 |
| --- | --- |
| 拉取请求 | 检查与打包，不发布 |
| 推送 `main` | 程序自上次发布后有改动时，发布预发布版 `v<下一正式版本>+<提交前 8 位>` |
| 手动触发并勾选发布 | 从 `main` 发布正式版 `v<版本>`，`package.json` 的版本必须等于下一正式版本 |

- 首个正式版为 `v0.1.1`，之后每次加一个补丁号；只有正式版会推进版本号。
- 三个平台都在对应系统上测试、构建、打包，并用包内文件实际启动一次，全部成功才发布。
- 产物为 `douyin-manager-<版本>-<windows-x64|windows-arm64|macos-arm64>.zip` 与 `SHA256SUMS`。包内自带 Node，解压即用。
- 没有正式版时保留最新 5 个预发布版；有正式版时保留 1 个更早的与之后最新 4 个。
- 程序没有签名，首次打开时 Windows 与 macOS 会提示，README 写明如何放行。

## 9. 开发清单

模型分工见 workflow.md（仅本机）。一次开发完成，不分阶段交付；依赖满足的任务并行。

| 编号 | 任务 | 文件 | 模型 | 备选 | 状态 |
| --- | --- | --- | --- | --- | --- |
| P0 | 登录方案验证、接口核对、项目骨架 | — | 主会话 | — | ✔ 完成 |
| C1 | CI、发版规则与打包 | `.github/` `scripts/` | 主会话 | — | ✔ 完成 |
| B1 | 数据表、查询、HTTP 路由、来源校验、SSE、设置 | `index.js` `db.js` | Dot high | Neon low → Sonnet medium → Astra low | ✔ 完成 |
| B2 | 两种浏览器连接、登录检测、页内请求、断线处理 | `browser.js` | Dot ultra | Helium high → Opus low → Astra low | ✔ 完成 |
| F1 | 设计变量、动画、控制条、点阵、荧光标记、弹窗、封面墙、头像墙 | `styles/` `components/` `App.vue` | Sonnet high | Dot ultra → Helium high | ✔ 完成 |
| B3 | 读取接口与字段整理，核实 §3.1 与图片视频加载 | `douyin.js` | Dot high | Neon low → Sonnet medium → Astra low | ✔ 完成 |
| B4 | 任务队列：间隔、上限、暂停继续、重启恢复、风控暂停 | `jobs.js` | Dot ultra | Helium high → Opus low → Astra low | ✔ 完成 |
| F2 | 总览、设置与账号添加 | `Overview.vue` `Settings.vue` | Sonnet medium | Dot high → Helium medium | ✔ 完成 |
| F3 | 作品、点赞、收藏、稍后再看 | `Works.vue` `Likes.vue` `Collections.vue` `WatchLater.vue` | Sonnet medium | Dot high → Helium medium | ✔ 完成 |
| F4 | 关注、粉丝 | `Following.vue` `Followers.vue` | Sonnet medium | Dot high → Helium medium | ✔ 完成 |
| F5 | 任务中心与控制条任务面板 | `Jobs.vue` `JobPanel.vue` | Sonnet low | Dot medium → Helium medium → Haiku xhigh | ✔ 完成 |
| B5 | 列表同步、导出、作品下载 | `sync.js` | Dot high | Neon low → Sonnet medium → Astra low | ✔ 完成 |
| B6 | 清理条件判断与扫描，附条件判断测试 | `clean.js` `clean.test.js` | Dot high | Neon low → Sonnet medium → Astra low | ✔ 完成 |
| B7 | 写入操作，核实 §3.2 | `douyin.js` | Dot high | Neon low → Sonnet medium → Astra low | ✔ 完成 |
| F6 | 清理关注流程、用户详情 | `Clean.vue` `UserDetail.vue` | Sonnet high | Dot ultra → Helium high | ✔ 完成 |
| V1 | 后端审查：误删误取关、任务恢复、来源校验 | 只读 | Astra high | Terra xhigh → Helium xhigh → Sonnet high | ✔ 完成 |
| V2 | 前端审查：状态、交互、动画、深色 | 只读 | Dot high（复审 Astra high） | Helium high → Sonnet high | ✔ 完成 |
| V3 | 实际运行全部页面并截图 | — | Haiku xhigh | Terra medium | ✔ 完成 |
| V4 | README 使用说明 | `README.md` | Haiku xhigh | Terra medium | ✔ 完成 |

前端在后端完成前按 §6.2 的接口用示例数据开发。
