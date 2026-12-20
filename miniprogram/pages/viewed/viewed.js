const api = require('../../utils/api');
const profile = require('../../utils/profile');
const fees = require('../../utils/fees');

Page({
  data: { loading: true, error: '', cards: [] },

  onShow() { this.loadData(); },

  async loadData() {
    this.setData({ loading: true, error: '' });
    try {
      const ids = profile.getViewed();
      const listings = await api.loadListings();
      const cards = ids.map(id => listings.find(l => l.id === id)).filter(Boolean).map(l => {
        const costs = fees.calculate(l.area, l.rent, l.propertyFee);
        return {
          id: l.id, title: l.title, cover: l.photos && l.photos[0] ? l.photos[0] : '',
          area: l.area, layout: l.layout, rentText: l.rent === null ? '面议' : l.rent + ' 元/㎡·月',
          monthlyText: costs.totalCents === null ? '' : '月合计 ¥' + fees.formatCents(costs.totalCents)
        };
      });
      this.setData({ loading: false, cards });
    } catch (error) {
      this.setData({ loading: false, error: error.message || '浏览记录读取失败。' });
    }
  },
  openListing(e) { wx.navigateTo({ url: '/pages/listing/listing?id=' + encodeURIComponent(e.currentTarget.dataset.id) }); },
  goHome() { wx.switchTab({ url: '/pages/home/home' }); }
});
