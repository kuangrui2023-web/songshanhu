const api = require('../../utils/api');
const fmt = require('../../utils/format');
const fees = require('../../utils/fees');
const searchUtil = require('../../utils/search');

const AREA_OPTS = [
  { label: '不限面积', value: '全部' },
  { label: '0–100㎡', value: '0-100' },
  { label: '100–200㎡', value: '100-200' },
  { label: '200–300㎡', value: '200-300' },
  { label: '300–500㎡', value: '300-500' },
  { label: '500–1000㎡', value: '500-1000' },
  { label: '1000㎡以上', value: '1000-' }
];
const RENT_OPTS = [
  { label: '不限租金', value: '全部' },
  { label: '20 元以下', value: '0-20' },
  { label: '20–30 元', value: '20-30' },
  { label: '30–40 元', value: '30-40' },
  { label: '40–60 元', value: '40-60' },
  { label: '60 元以上', value: '60-' }
];
const ORIENTATION_OPTS = ['全部', '东', '南', '西', '北', '东南', '东北', '西南', '西北'];
const DECORATION_OPTS = ['全部', '精装', '简装', '毛坯'];
const LAYOUT_OPTS = ['全部', '1+1', '2+1', '3+1', '5+1', '整层', '大开间'];
const SORT_OPTS = [
  { label: '综合排序', value: 'default' },
  { label: '租金从低到高', value: 'rent-asc' },
  { label: '租金从高到低', value: 'rent-desc' },
  { label: '面积从大到小', value: 'area-desc' },
  { label: '最新上架', value: 'new' }
];

function toCard(l) {
  const costs = fees.calculate(l.area, l.rent, l.propertyFee);
  return {
    id: l.id,
    title: l.title,
    cover: l.photos && l.photos[0] ? l.photos[0] : '',
    listingCode: l.listingCode,
    floor: l.floor,
    area: l.area,
    orientation: l.orientation,
    layout: l.layout,
    decoration: l.decoration,
    usage: l.usage,
    tag: l.tag,
    rentText: l.rent === null ? '面议' : String(l.rent),
    feeText: l.propertyFee === null ? '物业面议' : '物业 ' + l.propertyFee + ' 元',
    monthlyText: costs.totalCents === null ? '' : '月合计 ¥' + fees.formatCents(costs.totalCents),
    region: l.region
  };
}

Page({
  data: {
    loading: true,
    error: '',
    cards: [],
    allCount: 0,
    keyword: '',
    usage: '全部',
    region: '全部',
    regionIndex: 0,
    area: '全部',
    rent: '全部',
    orientation: '全部',
    decoration: '全部',
    layout: '全部',
    sort: 'default',
    regionOptions: ['全部'],
    areaOptions: AREA_OPTS,
    rentOptions: RENT_OPTS,
    orientationOptions: ORIENTATION_OPTS,
    decorationOptions: DECORATION_OPTS,
    layoutOptions: LAYOUT_OPTS,
    sortOptions: SORT_OPTS,
    areaIndex: 0,
    rentIndex: 0,
    orientationIndex: 0,
    decorationIndex: 0,
    layoutIndex: 0,
    sortIndex: 0,
    activeFilterCount: 0,
    filterOpen: false
  },

  onLoad(options) {
    const usage = options && options.usage ? decodeURIComponent(options.usage) : '全部';
    this.setData({ usage: ['写字楼', '厂房', '研发办公', '仓储'].includes(usage) ? usage : '全部' });
    this.loadData();
  },

  async loadData() {
    this.setData({ loading: true, error: '' });
    try {
      const listings = await api.loadListings();
      this.listings = listings;
      const regions = ['全部'].concat([...new Set(listings.map(l => l.region).filter(Boolean))]);
      this.setData({ loading: false, allCount: listings.length, regionOptions: regions });
      this.applyFilters();
    } catch (error) {
      this.setData({ loading: false, error: error.message || '暂时无法读取房源，请稍后重试。' });
    }
  },

  applyFilters() {
    const d = this.data;
    const filters = {
      usage: d.usage, region: d.region, area: d.area, rent: d.rent,
      orientation: d.orientation, decoration: d.decoration, layout: d.layout, sort: d.sort
    };
    const list = searchUtil.applyFilters(this.listings || [], filters, d.keyword);
    const activeFilterCount = ['usage', 'region', 'area', 'rent', 'orientation', 'decoration', 'layout']
      .filter(k => d[k] && d[k] !== '全部').length + (d.keyword ? 1 : 0);
    this.setData({ cards: list.map(toCard), activeFilterCount });
  },

  onKeywordInput(e) {
    this.setData({ keyword: e.detail.value });
    clearTimeout(this.kwTimer);
    this.kwTimer = setTimeout(() => this.applyFilters(), 150);
  },
  onClearKeyword() { this.setData({ keyword: '' }); this.applyFilters(); },
  onUsageTap(e) {
    this.setData({ usage: e.currentTarget.dataset.value });
    this.applyFilters();
  },
  toggleFilter() { this.setData({ filterOpen: !this.data.filterOpen }); },
  onPickerChange(e) {
    const key = e.currentTarget.dataset.key;
    const idx = Number(e.detail.value);
    const map = {
      region: ['regionOptions', 'region'],
      area: ['areaOptions', 'area'],
      rent: ['rentOptions', 'rent'],
      orientation: ['orientationOptions', 'orientation'],
      decoration: ['decorationOptions', 'decoration'],
      layout: ['layoutOptions', 'layout'],
      sort: ['sortOptions', 'sort']
    };
    const [optionsKey, dataKey] = map[key];
    const options = this.data[optionsKey];
    const value = key === 'region' || key === 'orientation' || key === 'decoration' || key === 'layout'
      ? options[idx] : options[idx].value;
    this.setData({ [key + 'Index']: idx, [dataKey]: value });
    this.applyFilters();
  },
  resetFilters() {
    this.setData({
      keyword: '', usage: '全部', region: '全部', regionIndex: 0, area: '全部', rent: '全部', orientation: '全部',
      decoration: '全部', layout: '全部', sort: 'default', areaIndex: 0, rentIndex: 0,
      orientationIndex: 0, decorationIndex: 0, layoutIndex: 0, sortIndex: 0
    });
    this.applyFilters();
  },
  openListing(e) {
    wx.navigateTo({ url: '/pages/listing/listing?id=' + encodeURIComponent(e.currentTarget.dataset.id) });
  },
  askConsult() {
    getApp().globalData.consultDraft = { type: '其他问题', content: '我想找松山湖园区办公室，请招商顾问联系我。' };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  reload() { this.loadData(); },
  onShareAppMessage() {
    return { title: '松山湖在租房源', path: '/pages/listings/listings' };
  }
});
