/**
 * 构建后 SEO / AEO 增强（postbuild 自动执行）：
 * 1. 把在租房源、园区楼宇等公开数据写入 out/experience/index.html 的 #view-home 静态快照
 *    （JS 启动后会被正常的 SPA 首页覆盖，不影响交互；不执行 JS 的爬虫也能读到真实内容）；
 * 2. 注入 WebSite / Organization / ItemList JSON-LD；
 * 3. 生成 out/sitemap.xml 与 out/llms.txt。
 *
 * 只读取 public_* 公开视图（匿名 key），读不到时静默跳过，不阻断构建。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "out");
const SITE = "https://www.dgpark.cn";

function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
const fileEnv = readEnvFile(path.join(ROOT, ".env.local"));
const SB = String(process.env.NEXT_PUBLIC_SUPABASE_URL || fileEnv.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const AK = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || fileEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const xml = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
const safeJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");
const listingUrl = (l) => `${SITE}/experience/?id=${encodeURIComponent(l.id)}`;
const buildingUrl = (b) => `${SITE}/experience/?building=${encodeURIComponent(b.id)}`;
const dateOnly = (value) => {
  const m = String(value || "").match(/^\d{4}-\d{2}-\d{2}/);
  return m ? m[0] : "";
};
const absUrl = (value) => {
  const s = String(value || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  return SITE + (s.startsWith("/") ? s : "/" + s);
};

async function sbGet(pathQuery, extraHeaders = {}) {
  const res = await fetch(`${SB}/rest/v1/${pathQuery}`, {
    headers: { apikey: AK, Authorization: `Bearer ${AK}`, ...extraHeaders },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function loadData() {
  if (!SB || !AK) return null;
  try {
    const [listingsRes, buildingsRes, unitsRes, countRes] = await Promise.all([
      sbGet("public_listings?select=id,title,category,floor,area,price,fee,decoration,layout,facing,region,park,building,listing_code,first_published_at,created_at,images&order=created_at.desc&limit=200"),
      sbGet("public_buildings?select=id,name,region,address,floors_count,updated_at&order=sort_order.asc,name.asc&limit=200"),
      sbGet("public_building_units?select=building_id,status&limit=5000"),
      sbGet("public_companies?select=id&limit=1", { Prefer: "count=exact", Range: "0-0" }),
    ]);
    const listings = await listingsRes.json();
    const buildings = await buildingsRes.json();
    const units = await unitsRes.json();
    const range = countRes.headers.get("content-range") || "";
    const totalMatch = range.match(/\/(\d+)$/);
    return {
      listings: Array.isArray(listings) ? listings : [],
      buildings: Array.isArray(buildings) ? buildings : [],
      units: Array.isArray(units) ? units : [],
      companyCount: totalMatch ? Number(totalMatch[1]) : null,
    };
  } catch (error) {
    console.warn(`[prerender-seo] 读取公开数据失败，跳过数据快照：${error instanceof Error ? error.message : error}`);
    return null;
  }
}

const data = await loadData();
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
const indexFile = path.join(OUT, "experience", "index.html");

if (fs.existsSync(indexFile)) {
  let html = fs.readFileSync(indexFile, "utf8");

  if (data) {
    const { listings, buildings, units, companyCount } = data;
    const vacantByBuilding = new Map();
    for (const u of units) {
      if (u.status === "vacant") vacantByBuilding.set(u.building_id, (vacantByBuilding.get(u.building_id) || 0) + 1);
    }
    const listingItems = listings.map((l) => {
      const price = l.price == null ? "租金面议" : `${l.price} 元/㎡·月`;
      const meta = [l.area != null ? `${l.area}㎡` : "", price, l.floor ? `${l.floor}层` : "", l.decoration || "", l.layout || ""].filter(Boolean).join(" · ");
      return `<li><a href="${esc(listingUrl(l))}">${esc(l.title || l.building || "在租房源")}</a>${meta ? `：${esc(meta)}` : ""}</li>`;
    }).join("");
    const buildingItems = buildings.map((b) => {
      const vacant = vacantByBuilding.get(b.id) || 0;
      return `<li><a href="${esc(buildingUrl(b))}">${esc(b.name)}</a>：${esc([b.region || "松山湖", b.floors_count ? `${b.floors_count} 层` : "", `空置办公室 ${vacant} 套`].filter(Boolean).join(" · "))}</li>`;
    }).join("");
    const snapshot = `<div class="seo-snapshot" style="max-width:1080px;margin:0 auto;padding:24px 18px;font-family:system-ui,'Microsoft YaHei',sans-serif;line-height:1.8;color:#14231D">
  <p style="color:#0B5C43;font-weight:700;font-size:13px;margin:0 0 6px">东莞 · 松山湖 / 企业空间与产业资源</p>
  <h1 style="font-size:28px;line-height:1.35;margin:0 0 10px">松山湖产业空间｜园区写字楼与厂房出租</h1>
  <p style="margin:0 0 14px">收录松山湖 <strong>${buildings.length}</strong> 栋园区楼宇、<strong>${listings.length}</strong> 套在租房源${companyCount != null ? `、<strong>${companyCount}</strong> 家公开工商登记企业` : ""}，支持按面积、租金和楼型筛选，并可在线预约看房或留言咨询。</p>
  ${listings.length ? `<h2 style="font-size:19px;margin:18px 0 6px">在租房源（${listings.length} 套）</h2><ul style="padding-left:20px;margin:0 0 12px">${listingItems}</ul>` : ""}
  ${buildings.length ? `<h2 style="font-size:19px;margin:18px 0 6px">园区楼宇（${buildings.length} 栋）</h2><ul style="padding-left:20px;margin:0 0 12px">${buildingItems}</ul>` : ""}
  <p style="margin:12px 0 0"><a href="${SITE}/experience/" style="color:#0B5C43;font-weight:700">打开松山湖产业空间完整找房首页 →</a></p>
</div>`;
    const marker = '<section class="view" id="view-home"></section>';
    if (html.includes(marker)) html = html.replace(marker, `<section class="view" id="view-home">${snapshot}</section>`);

    const jsonLd = [
      {
        "@context": "https://schema.org", "@type": "WebSite", name: "松山湖产业空间",
        url: `${SITE}/experience/`, inLanguage: "zh-CN",
        description: "东莞松山湖园区写字楼、厂房与研发空间的在租房源、楼栋楼层导览与公开工商企业名录。",
      },
      {
        "@context": "https://schema.org", "@type": "Organization", name: "松山湖产业空间",
        url: `${SITE}/`, areaServed: "东莞市松山湖",
      },
      ...(listings.length ? [{
        "@context": "https://schema.org", "@type": "ItemList", name: "松山湖在租房源",
        numberOfItems: listings.length,
        itemListElement: listings.map((l, i) => ({
          "@type": "ListItem", position: i + 1, url: listingUrl(l), name: l.title || "在租房源",
        })),
      }] : []),
    ];
    const ldScript = `<script type="application/ld+json">${safeJson(jsonLd)}</script>`;
    if (!html.includes("松山湖在租房源")) html = html.replace("</head>", `${ldScript}\n</head>`);

    const urls = [];
    urls.push({ loc: `${SITE}/experience/`, lastmod: today, changefreq: "daily", priority: "1.0" });
    for (const l of listings) {
      urls.push({ loc: listingUrl(l), lastmod: dateOnly(l.first_published_at || l.created_at) || today, changefreq: "weekly", priority: "0.8" });
    }
    for (const b of buildings) {
      urls.push({ loc: buildingUrl(b), lastmod: dateOnly(b.updated_at) || today, changefreq: "weekly", priority: "0.7" });
    }
    const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${xml(u.loc)}</loc><lastmod>${xml(u.lastmod)}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`).join("\n")}\n</urlset>\n`;
    fs.writeFileSync(path.join(OUT, "sitemap.xml"), sitemap, "utf8");

    const llms = `# 松山湖产业空间\n\n> 东莞松山湖园区写字楼、厂房与研发空间的在租房源、园区楼宇楼层导览与公开工商企业名录，由园区招商顾问提供咨询与看房预约。数据来自网站公开页面，快照日期：${today}。\n\n## 核心页面\n- [找房首页](${SITE}/experience/)：在租房源 ${listings.length} 套、园区楼宇 ${buildings.length} 栋${companyCount != null ? `、公开工商登记企业 ${companyCount} 家` : ""}\n\n## 在租房源\n${listings.map((l) => `- [${l.title || "在租房源"}](${listingUrl(l)})${l.listing_code ? `（房源编号 ${l.listing_code}）` : ""}：${[l.area != null ? `${l.area}㎡` : "", l.price == null ? "租金面议" : `${l.price} 元/㎡·月`, l.fee == null ? "" : `物业费 ${l.fee} 元/㎡·月`, l.floor ? `${l.floor} 层` : "", l.decoration || "", l.layout || "", l.facing ? `朝${l.facing}` : ""].filter(Boolean).join("，")}`).join("\n")}\n\n## 园区楼宇\n${buildings.map((b) => `- [${b.name}](${buildingUrl(b)})：${[b.region || "松山湖", b.floors_count ? `${b.floors_count} 层` : "", b.address || "", `空置办公室 ${vacantByBuilding.get(b.id) || 0} 套`].filter(Boolean).join("，")}`).join("\n")}\n\n## 入驻企业\n- 网站公开展示 ${companyCount != null ? companyCount : ""} 家企业的工商登记信息（法人姓名、电话、邮箱、统一社会信用代码已脱敏），可在首页点击「入驻企业」按名称、行业、楼栋搜索。\n\n## 说明\n- 房源资料由园区招商发布，具体在租状态、价格和交付条件以招商顾问确认为准。\n- 咨询或预约看房请打开找房首页，在房源详情页点击「预约看房 / 咨询底价」或「留言咨询」。\n`;
    fs.writeFileSync(path.join(OUT, "llms.txt"), llms, "utf8");
    console.log(`[prerender-seo] 已注入首页快照、JSON-LD，并生成 sitemap.xml（${urls.length} 条）与 llms.txt（房源 ${listings.length}、楼栋 ${buildings.length}）`);
  } else {
    const jsonLd = [{ "@context": "https://schema.org", "@type": "WebSite", name: "松山湖产业空间", url: `${SITE}/experience/`, inLanguage: "zh-CN" }];
    if (!html.includes("schema.org")) html = html.replace("</head>", `<script type="application/ld+json">${safeJson(jsonLd)}</script>\n</head>`);
    console.log("[prerender-seo] 无公开数据，仅写入基础结构化数据");
  }
  fs.writeFileSync(indexFile, html, "utf8");
}
