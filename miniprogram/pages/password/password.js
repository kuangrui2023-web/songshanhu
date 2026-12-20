const auth = require('../../utils/auth');

Page({
  data: {
    password: '',
    confirm: '',
    showPassword: false,
    showConfirm: false,
    error: '',
    submitting: false
  },

  onLoad() {
    if (!auth.isLoggedIn()) wx.redirectTo({ url: '/pages/auth/auth' });
  },
  onPasswordInput(e) { this.setData({ password: e.detail.value, error: '' }); },
  onConfirmInput(e) { this.setData({ confirm: e.detail.value, error: '' }); },
  togglePassword() { this.setData({ showPassword: !this.data.showPassword }); },
  toggleConfirm() { this.setData({ showConfirm: !this.data.showConfirm }); },

  async submit() {
    if (this.data.submitting) return;
    const p1 = String(this.data.password || ''), p2 = String(this.data.confirm || '');
    if (p1.length < 8 || p1.length > 72) { this.setData({ error: '请填写 8 至 72 位新密码。' }); return; }
    if (p1 !== p2) { this.setData({ error: '两次输入的密码不一致。' }); return; }
    this.setData({ submitting: true, error: '' });
    try {
      await auth.updatePassword(p1);
      this.setData({ submitting: false });
      wx.showToast({ title: '密码已修改', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 400);
    } catch (error) {
      this.setData({ submitting: false, error: error.message || '密码未能保存，请稍后重试。' });
    }
  }
});
