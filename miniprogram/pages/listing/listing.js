const api = require('../../utils/api');
const fmt = require('../../utils/format');
const fees = require('../../utils/fees');
const profile = require('../../utils/profile');

function viewModel(l) {
  const costs = fees.calculate(l.area, l.rent, l.propertyFee);
  const monthly = cents => cents === null ? '待确认' : '¥' + fees.formatCents(cents);
  const facts = [
    ['业态', l.usage],
    ['所属片区', l.region || '待确认'],
    ['楼层', l.floor || '待确认'],
    ['面积', l.area ? l.area + '㎡' : '待补充'],
    ['装修', l.decoration],
    ['朝向', l.orientation],
    ['格局', l.layout]
  ];
  if (l.freeRentPeriod) facts.push(['免租期', l.freeRentPeriod]);
  if (l.paymentTerms) facts.push(['付款方式', l.paymentTerms]);
  if (l.facilities) facts.push(['配套', l.facilities]);
  (l.additionalFields || []).forEach(([k, v]) => facts.push([k, String(v)]));
  const photos = l.photos && l.photos.length ? l.photos : [];
  return {
    id: l.id,
    title: l.title || [l.region, l.building, l.area + '㎡'].filter(Boolean).join(' '),
    listingCode: l.listingCode,
    tag: l.tag,
    photos,
    hasPhotos: photos.length > 0,
    videos: l.videos || [],
    usage: l.usage,
    region: l.region,
    building: l.building,
    room: l.room,
    floor: l.floor,
    area: l.area,
    areaText: l.area ? l.area + '㎡' : '待补充',
    rent: l.rent,
    rentText: l.rent === null ? '租金面议' : String(l.rent),
    feeText: l.propertyFee === null ? '物业费待补充' : '物业费 ¥' + l.propertyFee + '/㎡·月',
    monthlyRent: monthly(costs.rentCents),
    monthlyFee: monthly(costs.feeCents),
    monthlyTotal: monthly(costs.totalCents),
    monthlyRentFormula: l.rent === null || !(Number(l.area) > 0) ? '面积或租金单价待确认' : l.area + '㎡ × ' + l.rent + '元/㎡·月',
    monthlyFeeFormula: l.propertyFee === null || !(Number(l.area) > 0) ? '面积或物业单价待确认' : l.area + '㎡ × ' + l.propertyFee + '元/㎡·月',
    desc: l.desc || '这套房源暂未填写详细介绍。可以点「预约看房」或「问租金」，顾问会发你实拍视频和完整费用清单。',
    contact: l.contact || '招商顾问',
    phone: l.phone || '',
    wechat: l.wechat || '',
    agentFeeText: l.agentFee === true ? '有' : l.agentFee === false ? '无' : '',
    facts,
    agentFee: l.agentFee,
    contactInitial: String(l.contact || '招').slice(0, 1)
  };
}

Page({
  data: {
    loading: true,
    notFound: false,
    error: '',
    item: null,
    current: 0,
    showCosts: false
  },

  onLoad(options) {
    this.id = options && options.id ? decodeURIComponent(options.id) : '';
    this.loadData();
  },

  async loadData() {
    if (!this.id) { this.setData({ loading: false, notFound: true }); return; }
    this.setData({ loading: true, error: '', notFound: false });
    try {
      const listings = await api.loadListings();
      const item = listings.find(l => l.id === this.id);
      if (!item) { this.setData({ loading: false, notFound: true }); return; }
      this.listing = item;
      profile.addViewed(item.id);
      api.recordEvent('listing_view', item.id);
      const vm = viewModel(item);
      this.setData({ loading: false, item: vm });
      wx.setNavigationBarTitle({ title: (item.title || '房源详情').slice(0, 18) });
    } catch (error) {
      this.setData({ loading: false, error: error.message || '暂时无法读取房源详情，请稍后重试。' });
    }
  },

  onSwiperChange(e) { this.setData({ current: e.detail.current }); },
  previewPhoto(e) {
    const photos = (this.data.item && this.data.item.photos) || [];
    if (!photos.length) return;
    wx.previewImage({ current: photos[e.currentTarget.dataset.index || 0], urls: photos });
  },
  toggleCosts() { this.setData({ showCosts: !this.data.showCosts }); },
  callPhone() {
    const phone = this.data.item && this.data.item.phone;
    if (phone) wx.makePhoneCall({ phoneNumber: phone });
  },
  copyWechat() {
    const wechat = this.data.item && this.data.item.wechat;
    if (!wechat) return;
    wx.setClipboardData({ data: wechat, success: () => wx.showToast({ title: '微信号已复制', icon: 'none' }) });
  },
  consult(e) {
    const type = e.currentTarget.dataset.type || '预约看房';
    const item = this.data.item;
    if (!item) return;
    const content = type === '预约看房'
      ? '想预约看房。企业/团队：____；人数：约 __ 人；意向面积：__㎡；计划入驻时间：__；还需要：□ 工商注册 □ 补贴申报 □ 装修 □ 不需要'
      : `想了解这套房源的租金、免租期和补贴政策：${item.title}`;
    getApp().globalData.consultDraft = {
      listingId: item.id,
      listingTitle: item.title,
      listingSummary: `${item.floor || ''} 层 · ${item.areaText} · ${item.orientation || ''}向 · ${item.rentText}`,
      type,
      content
    };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  reload() { this.loadData(); },
  goConsultList() { wx.navigateTo({ url: '/pages/consult/consult' }); },
  onShareAppMessage() {
    const item = this.data.item;
    return {
      title: item ? `${item.title} · ${item.rentText === '租金面议' ? '租金面议' : item.rentText + '元/㎡·月'}` : '松山湖在租房源',
      path: '/pages/listing/listing?id=' + encodeURIComponent(this.id || ''),
      imageUrl: item && item.photos && item.photos[0] ? item.photos[0] : undefined
    };
  }
});
