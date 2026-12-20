# 松山湖产业空间 · 微信小程序（网页前台复刻版）

本目录是原生微信小程序工程（WXML / WXSS / JS），复用网站当前的 Supabase 公共数据、公开视图、留言 RPC、客户资料 RPC、账号 Auth 与 AI 找房 Edge Function。

## 本地预览（测试号）

1. 安装 **微信开发者工具**（稳定版）。
2. 打开开发者工具 → **导入项目**：
   - 目录：`e:\claude code\songshanhu-own\miniprogram`
   - AppID：选择 **测试号**（`project.config.json` 已写入 `touristappid`）
   - 后端服务：不使用云服务
3. 进入项目后，右上角 **详情 → 本地设置**：
   - 勾选 **不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书**
   - 基础库建议 ≥ 2.20（AI 流式搜索用到 `enableChunked`）
4. 点击 **编译**。首页应读取到真实数据：4 套在租房源、14 栋楼宇、31 套空置、3,441 家公开工商登记企业。
5. 真机预览：点 **预览** 生成二维码，用微信扫码（测试号对体验成员有限制，按开发者工具提示添加）。

> 测试阶段 `urlCheck: false` 只是开发工具跳过域名校验，**不能用于正式发布**。

## 已实现功能（对应网页前台）

- **首页**：Hero 文案、AI 找房（流式阶段提示、推荐结果、本地规则兜底、顾问留资入口）、快捷示例词、4 个入口（写字楼 / 厂房 / 产业资源 / 公开工商登记企业）、KPI、楼栋导览（默认 6 栋可展开全部 14 栋、有空置优先、租金参考）、在租房源、每日轮换 3 家企业、招商热线 `15999795479` 与服务时间。
- **房源**：在租房源列表（关键词搜索 + 类型/片区/面积/租金/朝向/装修/格局/排序筛选）、房源详情（相册预览、每月费用明细、房源参数、招商联系、拨打电话/复制微信、预约看房 / 问租金入口、分享）。
- **楼栋**：楼栋详情、分栋标签、楼层导览（登记企业 / 空置 / 预留，在租单元带「在租」标记并可跳转房源详情）、楼栋企业列表、格子弹窗与预约咨询。
- **企业**：公开工商登记企业名录（3,441 家，搜索防抖、片区筛选、行业分布图、显示更多）、企业详情（工商信息、脱敏说明、标签、经营范围按需加载、联系顾问）。
- **留言与账号**：在线咨询表单（类型、称呼、手机号、留言、隐私同意、校验、回执）、我的留言（未登录本机回执 / 已登录账号云端同步、待回复/已回复、撤回、修改后重新留言）；登录 / 注册 / 找回密码（密码显示切换、注册强度提示、回车提交）；账号面板、修改密码。
- **我的**：已登录头部、完善联系资料提示卡、新手快捷入口（找房源 / 咨询招商顾问 / 填写选址需求）、我的企业 / 我的需求表单与本地记录、浏览记录、招商热线、关于平台、退出登录、清除本机资料。
- **产业资源**：资源类型介绍 + 人工对接需求入口。

## 目录结构

```
miniprogram/
├── app.js / app.json / app.wxss     全局入口、路由、TabBar、主题样式
├── project.config.json              开发者工具配置（appid=touristappid）
├── utils/
│   ├── config.js                    Supabase URL / 公开 publishable key / 热线
│   ├── api.js                       wx.request 封装、公开数据、留言 RPC、AI 流式搜索
│   ├── auth.js                      客户账号登录/注册/找回/改密/我的留言
│   ├── profile.js                   本机联系资料、留言回执、浏览记录
│   ├── fees.js                      月租金/物业费计算
│   ├── search.js                    本地找房条件解析与筛选（AI 兜底）
│   ├── ai.js                        联系方式本地回答 + AI 搜索 + 本地兜底
│   └── format.js                    金额/电话打码/日期等格式化
└── pages/                           15 个页面（home、listings、listing、building、companies、company、consult、message、mine、auth、profile、account、password、viewed、resources）
```

## 上线前必须处理的 4 件事

1. **换成正式 AppID**：注册微信小程序（建议企业/个体工商户主体，房产/招商类目审核更稳），把 `project.config.json` 的 `appid` 换成正式 AppID。
2. **解决请求域名备案**：正式版小程序只能请求在公众平台配置的 **已备案 HTTPS 域名**。
   - 当前 `spxdyzsudlmmwvjuyvul.supabase.co` 与 `www.dgpark.cn` 均无法作为小程序 request 合法域名直接上线。
   - 方案 A（推荐）：开通 **微信云开发**，在云函数里转发 Supabase 请求（云函数服务端不受小程序域名限制，免备案；需注意云开发套餐/额度）。前端把 `utils/api.js` 的 `wx.request` 替换成 `wx.cloud.callFunction` 即可，页面无需改动。
   - 方案 B：用**已备案域名 + 云服务器/Serverless** 部署一层反向代理转发到 Supabase，把 `utils/config.js` 的 `supabaseUrl` 改为代理域名，并在小程序后台配置 request 合法域名；图片域名也要用同一代理或已备案域名。
3. **类目与资质**：小程序涉及房源/招商/企业服务，需在公众平台选择对应服务类目并按审核要求提供资质；含 AI 生成内容时可能还需补充 AI 相关类目/说明，审核前可先隐藏 AI 找房入口。
4. **隐私协议**：在小程序后台配置《用户隐私保护指引》，说明收集称呼、手机号、留言内容、账号邮箱的用途；联系资料目前保存在小程序本机，留言/回执会提交到 Supabase。

## 已同步调整的后端

- `supabase/functions/ai-search/index.ts`：允许微信小程序请求（无 `Origin` 或 `https://servicewechat.com`），已重新部署到 Supabase。
- 其余使用现有公开视图与 RPC，无需改表：`public_listings`、`public_buildings`、`public_building_units`、`public_companies`、`site_settings`、`submit_site_inquiry`、`read_site_reply`、`withdraw_site_inquiry`、`save_site_customer_profile`、`record_site_event`、`list_my_inquiries`。

## 安全说明

- `utils/config.js` 只包含公开的 Supabase publishable key（与网站公开 `config.js` 一致），不包含 `service_role`、快查、DeepSeek 等任何密钥。
- 留言、客户资料、账号登录均走现有 Supabase RLS / RPC 校验；不要在 `miniprogram/` 中放入 `.env.local` 或服务端密钥。
