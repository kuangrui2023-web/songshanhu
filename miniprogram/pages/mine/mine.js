const fmt = require('../../utils/format');
const auth = require('../../utils/auth');
const profile = require('../../utils/profile');
const api = require('../../utils/api');

Page({
  data: {
    loggedIn: false,
    email: '',
    accountName: '',
    accountInitial: 'A',
    visitor: null,
    visitorInitial: '游',
    loadingMsgs: false,
    accountError: '',
    stats: { messages: 0, replied: 0, viewed: 0 },
    canSetup: false,
    showOnboarding: false,
    hotline: fmt.HOTLINE_FALLBACK,
    serviceHours: fmt.SERVICE_HOURS,
    showAbout: false
  },

  onShow() {
    this.refresh();
  },

  async refresh() {
    const loggedIn = auth.isLoggedIn();
    const session = auth.current();
    const email = session ? session.user.email : '';
    const accountName = email ? email.split('@')[0] : '';
    const visitor = profile.getVisitor();
    const viewed = profile.getViewed().length;
    const visitorView = visitor ? Object.assign({}, visitor, {
      initial: fmt.initial(visitor.nick, '游'),
      phoneMasked: fmt.maskPhone(visitor.phone)
    }) : null;
    const hotline = fmt.hotlineOf(getApp().globalData.settings);
    this.setData({
      loggedIn, email,
      accountName: accountName || '已登录用户',
      accountInitial: (accountName || 'A').slice(0, 1).toUpperCase(),
      visitor: visitorView,
      visitorInitial: visitorView ? visitorView.initial : '游',
      hotline,
      canSetup: loggedIn && !(visitor && visitor.customerCode),
      stats: { messages: 0, replied: 0, viewed, },
      loadingMsgs: loggedIn,
      accountError: ''
    });

    if (loggedIn) {
      try {
        const rows = await auth.listMyInquiries();
        const messages = rows.map(profile.accountRowToMessage);
        const replied = messages.filter(m => m.status === 'replied' || m.status === 'done').length;
        this.setData({
          loadingMsgs: false,
          stats: { messages: messages.length, replied, viewed },
          showOnboarding: messages.length === 0,
          canSetup: !(visitor && visitor.customerCode)
        });
      } catch (error) {
        this.setData({ loadingMsgs: false, accountError: error.message || '账号留言读取失败，请稍后重试。' });
      }
    } else {
      const local = profile.getLocalMessages();
      const replied = local.filter(m => m.status === 'replied' || m.status === 'done').length;
      this.setData({
        loadingMsgs: false,
        stats: { messages: local.length, replied, viewed },
        showOnboarding: false
      });
    }
    api.loadSettings().then(s => this.setData({ hotline: fmt.hotlineOf(s) })).catch(() => {});
  },

  openAccount() { wx.navigateTo({ url: '/pages/account/account' }); },
  goLogin() { wx.navigateTo({ url: '/pages/auth/auth' }); },
  goProfile() { wx.navigateTo({ url: '/pages/profile/profile' }); },
  goMyCompany() { wx.navigateTo({ url: '/pages/profile/profile?tab=company' }); },
  goMyNeeds() { wx.navigateTo({ url: '/pages/profile/profile?tab=needs' }); },
  goViewed() { wx.navigateTo({ url: '/pages/viewed/viewed' }); },
  goMessages() { wx.switchTab({ url: '/pages/message/message' }); },
  goHome() { wx.switchTab({ url: '/pages/home/home' }); },
  goConsult() { wx.navigateTo({ url: '/pages/consult/consult' }); },
  goPassword() { wx.navigateTo({ url: '/pages/password/password' }); },
  reloadAccount() { this.refresh(); },
  callHotline() { wx.makePhoneCall({ phoneNumber: this.data.hotline }); },
  showAbout() { this.setData({ showAbout: true }); },
  closeAbout() { this.setData({ showAbout: false }); },
  noop() {},

  logout() {
    wx.showModal({
      title: '退出登录',
      content: '退出后需要重新输入邮箱和密码；本机保存的匿名留言回执仍然保留。',
      confirmText: '退出登录',
      confirmColor: '#B42318',
      success: (res) => {
        if (!res.confirm) return;
        auth.signOut().then(() => {
          wx.showToast({ title: '已退出登录', icon: 'none' });
          this.refresh();
        });
      }
    });
  },
  clearVisitor() {
    wx.showModal({
      title: '清除本机资料',
      content: '云端已提交资料会保留；本机将失去原客户编号的修改凭据，暂不能凭手机号找回。确定清除吗？',
      confirmText: '清除',
      confirmColor: '#B42318',
      success: (res) => {
        if (!res.confirm) return;
        profile.clearVisitor();
        wx.showToast({ title: '已清除本机资料', icon: 'none' });
        this.refresh();
      }
    });
  },
  onShareAppMessage() {
    return { title: '松山湖产业空间', path: '/pages/home/home' };
  }
});
