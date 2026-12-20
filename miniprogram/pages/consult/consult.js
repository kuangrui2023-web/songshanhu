const api = require('../../utils/api');
const fmt = require('../../utils/format');
const profile = require('../../utils/profile');
const auth = require('../../utils/auth');

const TYPES = ['预约看房', '租金咨询', '补贴政策', '其他问题'];

Page({
  data: {
    types: TYPES,
    type: '预约看房',
    name: '',
    phone: '',
    content: '',
    consent: false,
    listingId: '',
    listingTitle: '',
    listingSummary: '',
    hotline: fmt.HOTLINE_FALLBACK,
    serviceHours: fmt.SERVICE_HOURS,
    submitting: false,
    error: '',
    success: false,
    loggedIn: false
  },

  onLoad() {
    const app = getApp();
    const draft = app.globalData.consultDraft || {};
    app.globalData.consultDraft = null;
    const visitor = profile.getVisitor();
    const state = {
      type: TYPES.includes(draft.type) ? draft.type : '预约看房',
      name: (visitor && visitor.nick) || '',
      phone: (visitor && visitor.phone) || '',
      content: draft.content || '',
      listingId: draft.listingId || '',
      listingTitle: draft.listingTitle || '',
      listingSummary: draft.listingSummary || '',
      loggedIn: auth.isLoggedIn()
    };
    if (!state.content && state.type === '预约看房') {
      state.content = '想预约看房。企业/团队：____；人数：约 __ 人；意向面积：__㎡；计划入驻时间：__；还需要：□ 工商注册 □ 补贴申报 □ 装修 □ 不需要';
    }
    this.setData(state);
    api.loadSettings().then(s => this.setData({ hotline: fmt.hotlineOf(s) })).catch(() => {});
    if (state.listingId && !state.listingTitle) {
      api.loadListings().then(listings => {
        const item = listings.find(l => l.id === state.listingId);
        if (!item) return;
        this.setData({
          listingTitle: item.title,
          listingSummary: `${item.floor || ''} 层 · ${item.area || ''}㎡ · ${item.orientation || ''}向 · ${item.rent === null ? '租金面议' : item.rent + ' 元/㎡·月'}`
        });
      }).catch(() => {});
    }
  },

  onShow() {
    this.setData({ loggedIn: auth.isLoggedIn() });
  },

  onTypeTap(e) {
    const type = e.currentTarget.dataset.type;
    this.setData({ type, error: '' });
    if (type === '预约看房' && !this.data.content) {
      this.setData({ content: '想预约看房。企业/团队：____；人数：约 __ 人；意向面积：__㎡；计划入驻时间：__；还需要：□ 工商注册 □ 补贴申报 □ 装修 □ 不需要' });
    }
  },
  onInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [field]: e.detail.value, error: '' });
  },
  onConsentChange(e) {
    this.setData({ consent: Array.isArray(e.detail.value) && e.detail.value.length > 0, error: '' });
  },

  async submit() {
    if (this.data.submitting) return;
    const name = String(this.data.name || '').trim();
    const phone = String(this.data.phone || '').trim();
    const content = String(this.data.content || '').trim();
    const type = this.data.type || '其他问题';
    if (!name || name.length > 40) { this.setData({ error: '请填写 40 字以内的称呼。' }); return; }
    if (!/^1[3-9]\d{9}$/.test(phone)) { this.setData({ error: '请填写正确的 11 位手机号。' }); return; }
    if (content.length < 4 || content.length > 3800) { this.setData({ error: '留言内容需要 4 至 3800 字。' }); return; }
    if (!this.data.consent) { this.setData({ error: '请先勾选同意招商顾问联系你。' }); return; }
    this.setData({ submitting: true, error: '' });
    try {
      const visitor = profile.getVisitor();
      const payload = {
        kind: 'inquiry',
        listing_id: this.data.listingId || null,
        company: (visitor && visitor.company && visitor.company.name) || '个人访客',
        contact: name,
        phone,
        request_text: '【' + type + '】' + content,
        consent: true,
        details: {},
        website: ''
      };
      await profile.submitInquiry(payload);
      this.setData({ submitting: false, success: true });
      wx.showToast({ title: '留言已送达', icon: 'success' });
    } catch (error) {
      this.setData({ submitting: false, error: (error.message || '提交未完成，请稍后重试。') + ' 填写内容已保留。' });
    }
  },

  goMessages() { wx.switchTab({ url: '/pages/message/message' }); },
  newConsult() {
    this.setData({
      success: false, content: this.data.type === '预约看房' ? '想预约看房。企业/团队：____；人数：约 __ 人；意向面积：__㎡；计划入驻时间：__；还需要：□ 工商注册 □ 补贴申报 □ 装修 □ 不需要' : '',
      consent: false, error: '', listingId: '', listingTitle: '', listingSummary: ''
    });
  },
  callHotline() { wx.makePhoneCall({ phoneNumber: this.data.hotline }); }
});
