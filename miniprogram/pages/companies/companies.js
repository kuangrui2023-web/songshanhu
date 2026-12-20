const api = require('../../utils/api');
const fmt = require('../../utils/format');

const PAGE = 20;

function toCard(c) {
  const meta = [c.industry, [c.park, c.building, c.floor, c.room].filter(Boolean).join(' · '), fmt.yearText(c), c.size].filter(Boolean);
  return {
    id: c.id,
    name: c.name,
    initial: fmt.initial(c.name),
    meta,
    tags: (c.tags || []).slice(0, 3)
  };
}

Page({
  data: {
    loading: true,
    error: '',
    total: 0,
    keyword: '',
    park: '全部',
    parks: ['全部'],
    industry: '全部',
    industryChips: [],
    chart: [],
    countText: '',
    cards: [],
    limit: PAGE,
    hasMore: false,
    remaining: 0
  },

  onLoad() {
    this.companies = [];
    this.loadData();
  },

  onShow() {
    const app = getApp();
    const pendingIndustry = app.globalData.companiesIndustry;
    if (pendingIndustry) {
      app.globalData.companiesIndustry = '';
      this.setData({ industry: pendingIndustry, park: '全部', keyword: '', limit: PAGE });
      if (this.companies.length) this.applyFilters();
    }
  },

  async loadData() {
    this.setData({ loading: true, error: '' });
    try {
      const companies = await api.loadCompanies();
      this.companies = companies;
      const parks = ['全部'].concat([...new Set(companies.map(c => c.park).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')));
      this.setData({ loading: false, total: companies.length, parks });
      this.applyFilters();
    } catch (error) {
      this.setData({ loading: false, error: error.message || '暂时无法读取企业名录，请稍后重试。' });
    }
  },

  industryCounts(list) {
    const map = new Map();
    list.forEach(item => {
      const name = item.industry || '未分类';
      map.set(name, (map.get(name) || 0) + 1);
    });
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'));
  },

  applyFilters() {
    const d = this.data;
    const k = String(d.keyword || '').trim().toLowerCase();
    const list = this.companies.filter(item => {
      if (d.park !== '全部' && item.park !== d.park) return false;
      if (d.industry !== '全部' && item.industry !== d.industry) return false;
      if (!k) return true;
      return (item.searchKey || '').includes(k);
    });
    const industries = this.industryCounts(list);
    const max = industries.length ? industries[0][1] : 1;
    const chart = industries.slice(0, 8).map(([name, count]) => ({
      name, short: fmt.shortIndustry(name), count, width: Math.max(4, Math.round(count / max * 100))
    }));
    const chips = [];
    if (d.industry !== '全部') chips.push({ name: '全部', label: fmt.shortIndustry(d.industry) + ' ×', on: true });
    else this.industryCounts(this.companies).slice(0, 6).forEach(([name, count]) => chips.push({ name, label: fmt.shortIndustry(name) + ' ' + count, on: false }));
    const shown = list.slice(0, d.limit);
    const empty = this.industryCounts(this.companies).slice(0, 6).map(([name, count]) => ({ name, label: fmt.shortIndustry(name) + ' ' + count, on: false }));
    this.setData({
      countText: list.length === this.companies.length ? `共 ${this.companies.length} 家` : `筛出 ${list.length} 家（全部 ${this.companies.length} 家）`,
      chart,
      industryChips: d.industry !== '全部' ? chips : empty,
      cards: shown.map(toCard),
      hasMore: shown.length < list.length,
      remaining: list.length - shown.length
    });
  },

  onKeywordInput(e) {
    this.setData({ keyword: e.detail.value, limit: PAGE });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.applyFilters(), 150);
  },
  onClearKeyword() { this.setData({ keyword: '', limit: PAGE }); this.applyFilters(); },
  onParkTap(e) {
    this.setData({ park: e.currentTarget.dataset.value, limit: PAGE });
    this.applyFilters();
  },
  onIndustryTap(e) {
    const name = e.currentTarget.dataset.name || '全部';
    this.setData({ industry: this.data.industry === name ? '全部' : name, limit: PAGE });
    this.applyFilters();
  },
  clearFilters() {
    this.setData({ keyword: '', park: '全部', industry: '全部', limit: PAGE });
    this.applyFilters();
  },
  loadMore() {
    this.setData({ limit: this.data.limit + PAGE });
    this.applyFilters();
  },
  openCompany(e) {
    wx.navigateTo({ url: '/pages/company/company?id=' + encodeURIComponent(e.currentTarget.dataset.id) });
  },
  reload() { this.loadData(); },
  askConsult() {
    getApp().globalData.consultDraft = { type: '其他问题', content: '我想了解松山湖园区企业入驻或办公场地，请招商顾问联系我。' };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  onShareAppMessage() {
    return { title: '松山湖公开工商登记企业名录', path: '/pages/companies/companies' };
  }
});
