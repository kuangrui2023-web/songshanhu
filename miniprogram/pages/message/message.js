const fmt = require('../../utils/format');
const auth = require('../../utils/auth');
const profile = require('../../utils/profile');

function statusLabel(status) {
  return status === 'pending' ? '待回复' : status === 'closed' ? '已完成' : '已回复';
}
function toView(m) {
  return {
    id: m.id,
    receipt: m.receipt,
    type: m.type || '在线咨询',
    content: m.content || '',
    createdAt: m.createdAt || '',
    status: m.status || 'pending',
    statusLabel: statusLabel(m.status || 'pending'),
    statusClass: (m.status || 'pending') === 'pending' ? 'pending' : 'done',
    reply: m.reply || '',
    repliedAt: m.repliedAt || '',
    listingTitle: m.listingTitle || '',
    listingId: m.listingId || '',
    phoneMasked: fmt.maskPhone(m.phone || ''),
    name: m.name || '',
    accountOwned: !!m.accountOwned
  };
}

Page({
  data: {
    loggedIn: false,
    email: '',
    accountName: '',
    accountInitial: 'A',
    visitorInitial: '访',
    loading: true,
    syncing: false,
    error: '',
    messages: [],
    visitor: null,
    stats: { total: 0, replied: 0, pending: 0 },
    redo: null,
    hotline: fmt.HOTLINE_FALLBACK
  },

  onShow() {
    this.refresh();
  },

  async refresh() {
    const loggedIn = auth.isLoggedIn();
    const session = auth.current();
    const email = session ? session.user.email : '';
    const visitor = profile.getVisitor();
    const accountName = email ? email.split('@')[0] : '';
    this.setData({ loggedIn, email, accountName, accountInitial: (accountName || 'A').slice(0, 1).toUpperCase(), visitorInitial: visitor && visitor.nick ? String(visitor.nick).slice(0, 1) : '访', visitor, loading: true, error: '' });
    try {
      let messages = [];
      if (loggedIn) {
        const rows = await auth.listMyInquiries();
        messages = rows.map(profile.accountRowToMessage);
      } else {
        messages = await profile.syncLocalMessages();
      }
      this.applyMessages(messages, loggedIn, visitor);
    } catch (error) {
      // 账号留言读取失败时保留已有本地记录
      const fallback = loggedIn ? [] : profile.getLocalMessages();
      this.applyMessages(fallback, loggedIn, visitor);
      this.setData({ error: error.message || '留言读取失败，请稍后重试。' });
    }
  },

  applyMessages(messages, loggedIn, visitor) {
    const list = messages.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    this.messages = list;
    const stats = {
      total: list.length,
      replied: list.filter(m => m.status === 'replied' || m.status === 'done').length,
      pending: list.filter(m => m.status === 'pending').length
    };
    const viewList = list.map(toView).map(v => {
      if (loggedIn) v.canWithdraw = !!v.receipt;
      else v.canWithdraw = !!v.receipt;
      return v;
    });
    this.setData({ messages: viewList, stats, loading: false });
  },

  newConsult() {
    getApp().globalData.consultDraft = { type: '预约看房', content: '想预约看房。企业/团队：____；人数：约 __ 人；意向面积：__㎡；计划入驻时间：__；还需要：□ 工商注册 □ 补贴申报 □ 装修 □ 不需要' };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  fillProfile() { wx.navigateTo({ url: '/pages/profile/profile' }); },
  goLogin() { wx.navigateTo({ url: '/pages/auth/auth' }); },
  openListing(e) {
    const id = e.currentTarget.dataset.id;
    if (id) wx.navigateTo({ url: '/pages/listing/listing?id=' + encodeURIComponent(id) });
  },
  refreshTap() {
    if (this.data.syncing) return;
    this.setData({ syncing: true });
    this.refresh().finally(() => this.setData({ syncing: false }));
  },
  withdraw(e) {
    const id = e.currentTarget.dataset.id;
    const msg = (this.messages || []).find(m => m.id === id);
    if (!msg) return;
    wx.showModal({
      title: '撤回这条留言？',
      content: '删除后将撤回后台待处理留言，可修改后重新提交；已回复的留言也会从列表移除。',
      confirmText: '确认撤回',
      confirmColor: '#B42318',
      success: (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '正在撤回…', mask: true });
        profile.withdrawMessage(msg).then(() => {
          wx.hideLoading();
          this.setData({ redo: { type: msg.type, content: msg.content, kind: msg.kind } });
          wx.showToast({ title: '已撤回', icon: 'success' });
          this.refresh();
        }).catch(error => {
          wx.hideLoading();
          wx.showModal({ title: '撤回失败', content: error.message || '请稍后重试', showCancel: false });
        });
      }
    });
  },
  editAgain() {
    const redo = this.data.redo;
    if (!redo) return;
    const types = ['预约看房', '租金咨询', '补贴政策', '其他问题'];
    getApp().globalData.consultDraft = {
      type: types.includes(redo.type) ? redo.type : '其他问题',
      content: redo.content
    };
    this.setData({ redo: null });
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  closeRedo() { this.setData({ redo: null }); },
  callHotline() { wx.makePhoneCall({ phoneNumber: fmt.HOTLINE_FALLBACK }); }
});
