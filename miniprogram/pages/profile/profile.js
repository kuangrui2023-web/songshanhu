const fmt = require('../../utils/format');
const profile = require('../../utils/profile');
const auth = require('../../utils/auth');

const INDUSTRY_OPTS = ['电子信息', '智能制造', '新材料', '新能源', '生物医药', '软件与信息服务', '数字经济', '现代服务业', '商贸物流', '金融投资', '其他'];
const NEED_TYPE_OPTS = ['办公场地', '研发场地', '厂房', '政策申报', '融资对接', '人才招聘', '供应链资源', '其他'];

Page({
  data: {
    tab: 'contact',
    loggedIn: false,
    email: '',
    visitor: null,
    initial: '游',
    customerCode: '',
    // 联系资料
    nick: '',
    phone: '',
    consent: false,
    saving: false,
    error: '',
    message: '',
    // 我的企业
    industries: INDUSTRY_OPTS,
    industryIndex: 0,
    coName: '',
    coProduct: '',
    coIntro: '',
    companyConsent: false,
    companySaving: false,
    // 我的需求
    needs: [],
    needTypes: NEED_TYPE_OPTS,
    needIndex: 0,
    needDesc: '',
    needConsent: false,
    needSaving: false
  },

  onLoad(options) {
    const tab = options && ['contact', 'company', 'needs'].includes(options.tab) ? options.tab : 'contact';
    this.loadData(tab);
  },

  onShow() {
    const visitor = profile.getVisitor();
    if (visitor) this.fillVisitor(visitor);
  },

  loadData(tab) {
    const visitor = profile.getVisitor();
    const session = auth.current();
    this.setData({
      tab,
      loggedIn: auth.isLoggedIn(),
      email: session ? session.user.email : '',
      visitor
    });
    if (visitor) this.fillVisitor(visitor);
  },

  fillVisitor(visitor) {
    const co = visitor.company || {};
    const needs = (visitor.needs || []).slice().reverse();
    const industryIndex = Math.max(0, INDUSTRY_OPTS.indexOf(co.industry || ''));
    this.setData({
      visitor,
      initial: fmt.initial(visitor.nick, '游'),
      customerCode: visitor.customerCode || '',
      nick: visitor.nick || '',
      phone: visitor.phone || '',
      coName: co.name || '',
      industryIndex,
      coProduct: co.product || '',
      coIntro: co.intro || '',
      needs
    });
  },

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    this.setData({ tab, error: '', message: '' });
  },

  onField(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [field]: e.detail.value, error: '', message: '' });
  },
  onConsent(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ [field]: e.detail.value.length > 0, error: '' });
  },
  onIndustryChange(e) { this.setData({ industryIndex: Number(e.detail.value) }); },
  onNeedTypeChange(e) { this.setData({ needIndex: Number(e.detail.value) }); },

  async saveContact() {
    if (this.data.saving) return;
    const nick = String(this.data.nick || '').trim();
    const phone = String(this.data.phone || '').trim();
    if (!nick || nick.length > 40) { this.setData({ error: '请填写 1 至 40 字的称呼。' }); return; }
    if (!/^1[3-9]\d{9}$/.test(phone)) { this.setData({ error: '请填写正确的 11 位手机号。' }); return; }
    if (!this.data.consent) { this.setData({ error: '请先勾选同意保存资料并由招商顾问联系。' }); return; }
    this.setData({ saving: true, error: '', message: '' });
    try {
      const visitor = await profile.saveProfile(nick, phone, true);
      this.fillVisitor(visitor);
      this.setData({ saving: false, message: '联系资料已保存' });
      wx.showToast({ title: '资料已保存', icon: 'success' });
    } catch (error) {
      this.setData({ saving: false, error: error.message || '保存未完成，请稍后重试。' });
    }
  },

  async submitCompany() {
    if (this.data.companySaving) return;
    const visitor = profile.getVisitor();
    if (!visitor) { this.setData({ error: '请先到「联系资料」填写称呼和手机号。', tab: 'contact' }); return; }
    const phone = String(this.data.phone || '').trim();
    const name = String(this.data.coName || '').trim();
    const industry = INDUSTRY_OPTS[this.data.industryIndex] || '';
    const product = String(this.data.coProduct || '').trim();
    const intro = String(this.data.coIntro || '').trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) { this.setData({ error: '请填写正确的手机号。' }); return; }
    if (!name) { this.setData({ error: '请填写企业名称。' }); return; }
    if (!this.data.companyConsent) { this.setData({ error: '请同意将企业资料用于本次招商联系。' }); return; }
    this.setData({ companySaving: true, error: '', message: '' });
    try {
      const company = { name, industry, product, intro };
      const payload = {
        kind: 'company', company: name, contact: visitor.nick, phone,
        request_text: '企业登记：' + name, details: company, consent: true, website: ''
      };
      const result = await profile.submitInquiry(payload);
      const next = Object.assign({}, profile.getVisitor() || visitor, {
        nick: visitor.nick, phone, company, companyReceipt: result.delivered.receipt, companyAt: fmt.fmtDateTime(new Date())
      });
      profile.saveVisitor(next);
      this.fillVisitor(next);
      this.setData({ companySaving: false, message: '企业资料已送达后台，可在「留言」中查看回复。' });
      wx.showToast({ title: '企业资料已提交', icon: 'success' });
    } catch (error) {
      this.setData({ companySaving: false, error: (error.message || '提交未完成') + ' 填写内容已保留。' });
    }
  },

  async submitNeed() {
    if (this.data.needSaving) return;
    const visitor = profile.getVisitor();
    if (!visitor) { this.setData({ error: '请先到「联系资料」填写称呼和手机号。', tab: 'contact' }); return; }
    const phone = String(this.data.phone || '').trim();
    const type = NEED_TYPE_OPTS[this.data.needIndex] || '其他';
    const description = String(this.data.needDesc || '').trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) { this.setData({ error: '请填写正确的手机号。' }); return; }
    if (description.length < 4 || description.length > 300) { this.setData({ error: '请填写 4 至 300 字需求描述。' }); return; }
    if (!this.data.needConsent) { this.setData({ error: '请同意将需求资料用于本次招商联系。' }); return; }
    this.setData({ needSaving: true, error: '', message: '' });
    try {
      const payload = {
        kind: 'need', company: (visitor.company && visitor.company.name) || '个人访客',
        contact: visitor.nick, phone, request_text: '【' + type + '】' + description,
        details: { type, description }, consent: true, website: ''
      };
      const result = await profile.submitInquiry(payload);
      const next = Object.assign({}, profile.getVisitor() || visitor);
      next.needs = (next.needs || []).concat([{
        nid: result.delivered.id, type, desc: description, receipt: result.delivered.receipt, at: fmt.fmtDateTime(new Date())
      }]);
      profile.saveVisitor(next);
      this.fillVisitor(next);
      this.setData({ needSaving: false, needDesc: '', needConsent: false, message: '需求已送达招商后台，可在「留言」中查看回复。' });
      wx.showToast({ title: '需求已提交', icon: 'success' });
    } catch (error) {
      this.setData({ needSaving: false, error: (error.message || '提交未完成') + ' 填写内容已保留。' });
    }
  },

  removeNeed(e) {
    const nid = e.currentTarget.dataset.nid;
    const visitor = profile.getVisitor();
    if (!visitor) return;
    wx.showModal({
      title: '移除本机记录',
      content: '移除本机记录不会撤销后台已收到的登记。确定移除吗？',
      confirmText: '移除',
      success: (res) => {
        if (!res.confirm) return;
        const next = Object.assign({}, visitor, { needs: (visitor.needs || []).filter(n => n.nid !== nid) });
        profile.saveVisitor(next);
        this.fillVisitor(next);
        wx.showToast({ title: '已移除本机记录', icon: 'none' });
      }
    });
  }
});
