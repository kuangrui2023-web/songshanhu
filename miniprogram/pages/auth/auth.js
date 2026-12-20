const auth = require('../../utils/auth');

Page({
  data: {
    mode: 'login',
    email: '',
    password: '',
    confirm: '',
    showPassword: false,
    showConfirm: false,
    pwdHint: '至少 8 位，建议同时包含字母和数字',
    pwdHintClass: '',
    submitting: false,
    error: '',
    notice: null
  },

  onLoad() {
    if (auth.isLoggedIn()) {
      wx.redirectTo({ url: '/pages/account/account' });
    }
  },

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === this.data.mode || this.data.submitting) return;
    this.setData({ mode, password: '', confirm: '', error: '', notice: null, showPassword: false, showConfirm: false });
  },
  onEmailInput(e) { this.setData({ email: e.detail.value, error: '' }); },
  onPasswordInput(e) {
    const value = e.detail.value;
    const state = { password: value, error: '' };
    if (this.data.mode === 'signup') {
      if (!value) { state.pwdHint = '至少 8 位，建议同时包含字母和数字'; state.pwdHintClass = ''; }
      else if (value.length < 8) { state.pwdHint = '密码至少需要 8 位'; state.pwdHintClass = 'weak'; }
      else if (/[A-Za-z]/.test(value) && /\d/.test(value)) { state.pwdHint = '密码强度良好'; state.pwdHintClass = 'strong'; }
      else { state.pwdHint = '长度已满足，再加数字或字母会更安全'; state.pwdHintClass = 'ok'; }
    }
    this.setData(state);
  },
  onConfirmInput(e) { this.setData({ confirm: e.detail.value, error: '' }); },
  togglePassword() { this.setData({ showPassword: !this.data.showPassword }); },
  toggleConfirm() { this.setData({ showConfirm: !this.data.showConfirm }); },

  async submit() {
    if (this.data.submitting) return;
    const mode = this.data.mode;
    const email = String(this.data.email || '').trim();
    const password = String(this.data.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { this.setData({ error: '请填写正确的邮箱地址。' }); return; }
    if (mode !== 'recover') {
      if (password.length < 8 || password.length > 72) { this.setData({ error: '请填写 8 至 72 位密码。' }); return; }
      if (mode === 'signup' && this.data.confirm !== password) { this.setData({ error: '两次输入的密码不一致。' }); return; }
    }
    this.setData({ submitting: true, error: '' });
    try {
      if (mode === 'recover') {
        await auth.recover(email);
        this.setData({
          submitting: false,
          notice: {
            title: '请查收重置邮件',
            text: `如果 ${email} 已注册，几分钟内会收到一封重置密码的邮件，请同时检查垃圾邮件箱。重置链接会打开网页版重置密码页，改好后回到小程序登录。`
          }
        });
        return;
      }
      if (mode === 'login') {
        await auth.signIn(email, password);
        this.setData({ submitting: false });
        wx.showToast({ title: '已登录', icon: 'success' });
        setTimeout(() => this.finish(), 350);
        return;
      }
      const result = await auth.signUp(email, password);
      this.setData({ submitting: false });
      if (result.needsConfirm) {
        this.setData({
          notice: {
            title: '注册成功，请验证邮箱',
            text: `我们已向 ${email} 发送验证邮件，完成验证后即可登录。`
          }
        });
        return;
      }
      wx.showToast({ title: '注册成功，已登录', icon: 'success' });
      setTimeout(() => this.finish(), 350);
    } catch (error) {
      this.setData({ submitting: false, error: error.message || '操作未完成，请稍后重试。' });
    }
  },

  finish() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/mine/mine' });
  },
  noticeAction() {
    const notice = this.data.notice;
    this.setData({ notice: null });
    if (notice && notice.title && notice.title.indexOf('注册成功') === 0) {
      this.setData({ mode: 'login', password: '', confirm: '', showPassword: false, showConfirm: false });
    }
  }
});
