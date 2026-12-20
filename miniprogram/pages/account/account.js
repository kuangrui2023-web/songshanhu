const auth = require('../../utils/auth');
const profile = require('../../utils/profile');

Page({
  data: {
    email: '',
    initial: 'A',
    messagesCount: 0,
    loading: true,
    hasProfile: false
  },

  onShow() {
    const session = auth.current();
    if (!session) {
      wx.redirectTo({ url: '/pages/auth/auth' });
      return;
    }
    this.setData({
      email: session.user.email || '',
      initial: (session.user.email || 'A').slice(0, 1).toUpperCase(),
      hasProfile: profile.hasProfile()
    });
    auth.listMyInquiries().then(rows => {
      this.setData({ loading: false, messagesCount: rows.length });
    }).catch(() => this.setData({ loading: false }));
  },

  goMessages() { wx.switchTab({ url: '/pages/message/message' }); },
  goPassword() { wx.navigateTo({ url: '/pages/password/password' }); },
  goProfile() { wx.navigateTo({ url: '/pages/profile/profile' }); },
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
          const pages = getCurrentPages();
          if (pages.length > 1) wx.navigateBack();
          else wx.switchTab({ url: '/pages/mine/mine' });
        });
      }
    });
  }
});
