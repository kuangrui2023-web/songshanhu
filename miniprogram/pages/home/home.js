const api = require('../../utils/api');
const fmt = require('../../utils/format');
const fees = require('../../utils/fees');
const ai = require('../../utils/ai');
const searchUtil = require('../../utils/search');

function listingCard(l) {
  const costs = fees.calculate(l.area, l.rent, l.propertyFee);
  return {
    id: l.id,
    title: l.title || [l.region, l.building, l.area + '㎡'].filter(Boolean).join(' '),
    cover: l.photos && l.photos[0] ? l.photos[0] : '',
    listingCode: l.listingCode || '',
    floor: l.floor || '',
    area: l.area || '',
    orientation: l.orientation || '',
    layout: l.layout || '',
    decoration: l.decoration || '',
    usage: l.usage || '写字楼',
    tag: l.tag || '',
    rentText: l.rent === null ? '面议' : String(l.rent),
    feeText: l.propertyFee === null ? '物业面议' : '物业 ' + l.propertyFee + ' 元',
    monthlyText: costs.totalCents === null ? '' : '月合计 ¥' + fees.formatCents(costs.totalCents)
  };
}

function dailyPicks(list, count) {
  if (list.length <= count) return list;
  const now = new Date();
  const seed = now.getFullYear() * 372 + (now.getMonth() + 1) * 31 + now.getDate();
  const picks = [];
  const used = new Set();
  const step = Math.max(1, Math.floor(list.length / count));
  for (let i = 0; picks.length < count && i < list.length * 2; i++) {
    const idx = (seed + i * step + i * i * 7) % list.length;
    if (!used.has(idx)) { used.add(idx); picks.push(list[idx]); }
  }
  return picks;
}

function industryCounts(list) {
  const map = new Map();
  list.forEach(item => {
    const name = item.industry || '未分类';
    map.set(name, (map.get(name) || 0) + 1);
  });
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'));
}

Page({
  data: {
    loading: true,
    error: '',
    listingsError: false,
    hotline: fmt.HOTLINE_FALLBACK,
    serviceHours: fmt.SERVICE_HOURS,
    listings: [],
    listingCards: [],
    buildingsExpanded: false,
    buildingCards: [],
    buildingTotal: 0,
    vacantTotal: 0,
    companyTotal: null,
    companyTotalText: '—',
    companyIndustries: 0,
    companyBuildings: 0,
    companyCards: [],
    topIndustries: [],
    companyError: false,
    companyLoading: true,
    officeCount: 0,
    factoryCount: 0,
    query: '',
    examples: [],
    searchLoading: false,
    searchStage: '',
    searchResult: null,
    searchError: '',
    searchHistory: []
  },

  onLoad() {
    this.companies = [];
    this.buildings = [];
    this.units = [];
    this.loadData();
  },

  onShow() {
    const app = getApp();
    if (app.globalData.settings && app.globalData.settings.hotline) {
      this.setData({ hotline: fmt.hotlineOf(app.globalData.settings) });
    }
  },

  async loadData() {
    this.setData({ loading: true, error: '', listingsError: false, companyError: false });
    try {
      const [settings, listings, buildings, units] = await Promise.all([
        api.loadSettings(), api.loadListings(), api.loadBuildings(), api.loadUnits()
      ]);
      this.listings = listings;
      this.buildings = buildings;
      this.units = units;
      const listingCards = listings.map(listingCard);
      const examples = this.buildExamples(listings);
      this.setData({
        loading: false,
        hotline: fmt.hotlineOf(settings),
        listings,
        listingCards,
        examples,
        officeCount: listings.filter(l => (l.usage || '写字楼') === '写字楼').length,
        factoryCount: listings.filter(l => l.usage === '厂房').length,
        buildingTotal: buildings.length,
        vacantTotal: units.filter(u => u.status === 'vacant').length
      });
      this.refreshBuildings();
      this.loadCompanyData();
    } catch (error) {
      this.setData({ loading: false, error: error.message || '暂时无法读取房源资料，请稍后重试。', listingsError: true });
    }
  },

  loadCompanyData() {
    this.companyLoaded = false;
    this.setData({ companyLoading: true, companyError: false });
    api.loadCompanies().then(companies => {
      this.companies = companies;
      this.companyLoaded = true;
      const stats = this.companyStats(companies);
      this.setData(Object.assign({ companyLoading: false }, stats));
      this.refreshBuildings();
    }).catch(() => {
      this.setData({ companyLoading: false, companyError: true, companyTotalText: '—' });
      this.refreshBuildings();
    });
  },

  companyStats(companies) {
    const industries = industryCounts(companies);
    const cards = dailyPicks(companies, 3).map(c => ({
      id: c.id,
      name: c.name,
      initial: fmt.initial(c.name),
      meta: [c.industry, [c.park, c.building, c.floor, c.room].filter(Boolean).join(' · '), fmt.yearText(c), c.size].filter(Boolean),
      tags: (c.tags || []).slice(0, 2)
    }));
    return {
      companyTotal: companies.length,
      companyTotalText: companies.length.toLocaleString(),
      companyIndustries: new Set(companies.map(c => c.industry).filter(Boolean)).size,
      companyBuildings: new Set(companies.map(c => c.building).filter(Boolean)).size,
      companyCards: cards,
      topIndustries: industries.slice(0, 4).map(([name, count]) => ({ name, short: fmt.shortIndustry(name), count }))
    };
  },

  refreshBuildings() {
    const companies = this.companies || [];
    const units = this.units || [];
    const cards = this.buildings.map(b => {
      const vacant = units.filter(u => u.buildingId === b.id && u.status === 'vacant');
      const bCompanies = companies.filter(c => c.buildingId ? c.buildingId === b.id : fmt.sameBuilding(c.building, b.name))
        .filter(c => !(c.tags || []).includes('集群注册') && !String(c.address || '').includes('集群注册'));
      const rents = vacant.map(u => u.rent).filter(n => Number.isFinite(Number(n)) && Number(n) > 0).sort((a, b) => a - b);
      const totalArea = vacant.reduce((sum, u) => sum + (Number(u.area) || 0), 0);
      return {
        id: b.id, name: b.name, region: b.region || '松山湖', initial: fmt.initial(b.name),
        cover: fmt.safeImage(b.coverUrl), floorsCount: b.floorsCount,
        description: b.description || '查看每层公开登记企业与空置办公室，按楼层快速找到合适位置。',
        companyCount: this.companyLoaded ? bCompanies.length : null,
        vacantCount: vacant.length,
        areaText: fmt.areaText(vacant),
        rentText: rents.length ? fmt.numberText(rents[0]) + ' 元/㎡·月起' : '',
        sortOrder: b.sortOrder
      };
    }).sort((a, b) => b.vacantCount - a.vacantCount || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh'));
    this.allBuildingCards = cards;
    this.setData({ buildingCards: this.data.buildingsExpanded ? cards : cards.slice(0, 6) });
  },

  buildExamples(listings) {
    const items = listings.filter(l => Number.isFinite(Number(l.area)) && Number(l.area) > 0);
    const examples = [];
    if (items.length) {
      const byArea = items.slice().sort((a, b) => Number(a.area) - Number(b.area));
      const mid = byArea[Math.floor(byArea.length / 2)];
      const max = byArea[byArea.length - 1];
      examples.push(Math.round(Number(mid.area)) + '㎡ 左右办公室');
      if (max && Math.round(Number(max.area)) > Math.round(Number(mid.area))) examples.push(Math.round(Number(max.area)) + '㎡ 以上');
      const known = mid.region && mid.region !== '园区待补充' ? mid.region : '';
      if (known && !examples.some(x => x.includes(known))) examples.push(known + (/片区|园$/.test(known) ? '' : '片区') + '在租办公室');
      if (mid.rent !== null && Number.isFinite(Number(mid.rent))) examples.push(Number(mid.rent) + ' 元/㎡·月左右');
    }
    if (!examples.length) examples.push('写字楼，100–300平');
    return examples.slice(0, 4);
  },

  onQueryInput(e) { this.setData({ query: e.detail.value, searchError: '' }); },
  onQuickTap(e) {
    const text = e.currentTarget.dataset.text;
    this.setData({ query: text }, () => { this.submitSearch(); });
  },
  onClearSearch() {
    this.setData({ query: '', searchResult: null, searchError: '', searchStage: '', searchHistory: [] });
  },
  onRetrySearch() { this.submitSearch(); },

  async submitSearch() {
    const query = String(this.data.query || '').trim();
    if (!query) { wx.showToast({ title: '先输入面积、预算或房源关键词', icon: 'none' }); return; }
    if (this.data.searchLoading) return;
    this.setData({ searchLoading: true, searchStage: 'researching', searchResult: null, searchError: '' });
    try {
      const result = await ai.searchAndRecommend(query, {
        history: this.data.searchHistory,
        onStage: state => this.setData({ searchStage: state })
      });
      const listings = this.listings || [];
      const matchCards = (result.matches || []).map(m => {
        const item = listings.find(l => l.id === m.id);
        if (!item) return null;
        const card = listingCard(item);
        card.reason = m.reason || '';
        return card;
      }).filter(Boolean);
      const mapped = {
        intent: result.intent || 'search',
        reply: result.reply || '',
        summary: result.summary || [],
        contactQuestion: result.intent === 'contact',
        codeSearch: false,
        calledModel: !!result.calledModel,
        matchCards
      };
      this.setData({
        searchLoading: false,
        searchResult: mapped,
        searchHistory: this.data.searchHistory.concat(query).slice(-3)
      });
    } catch (error) {
      this.setData({ searchLoading: false, searchError: error.message || '匹配未完成，请稍后重试。' });
    }
  },

  askConsult() {
    const q = String(this.data.query || '').trim();
    getApp().globalData.consultDraft = {
      type: '其他问题',
      content: q ? `我想找：${q}\n企业/团队：\n人数：\n意向面积：\n预算：\n计划入驻时间：` : '我想了解松山湖园区办公室，请招商顾问联系我。'
    };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },

  openListing(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/listing/listing?id=' + encodeURIComponent(id) });
  },
  openBuilding(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/building/building?id=' + encodeURIComponent(id) });
  },
  openCompany(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/company/company?id=' + encodeURIComponent(id) });
  },
  openCompanyByName(e) {
    const name = e.currentTarget.dataset.name || '';
    getApp().globalData.companiesIndustry = name;
    wx.switchTab({ url: '/pages/companies/companies' });
  },
  openCompanies() { wx.switchTab({ url: '/pages/companies/companies' }); },
  openListings(e) {
    const usage = (e.currentTarget.dataset.usage) || '';
    wx.navigateTo({ url: '/pages/listings/listings' + (usage ? '?usage=' + encodeURIComponent(usage) : '') });
  },
  onEntryUsage(e) {
    const usage = e.currentTarget.dataset.usage;
    if (usage === '厂房' && !this.data.factoryCount) {
      getApp().globalData.consultDraft = {
        type: '其他问题',
        content: '我想找松山湖厂房/研发空间。\n企业/团队：\n人数：\n意向面积：\n层高/承重/电力要求：\n计划入驻时间：'
      };
      wx.navigateTo({ url: '/pages/consult/consult' });
      return;
    }
    wx.navigateTo({ url: '/pages/listings/listings?usage=' + encodeURIComponent(usage || '') });
  },
  openResources() { wx.navigateTo({ url: '/pages/resources/resources' }); },
  toggleBuildings() {
    const expanded = !this.data.buildingsExpanded;
    this.setData({ buildingsExpanded: expanded, buildingCards: expanded ? this.allBuildingCards : this.allBuildingCards.slice(0, 6) });
  },
  callHotline() {
    wx.makePhoneCall({ phoneNumber: this.data.hotline });
  },
  reload() { this.loadData(); },

  onShareAppMessage() {
    return {
      title: '松山湖产业空间 · 园区房源与公开工商登记企业',
      path: '/pages/home/home'
    };
  }
});
