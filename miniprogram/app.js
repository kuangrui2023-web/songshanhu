const api = require('./utils/api');
const config = require('./utils/config');

App({
  globalData: {
    settings: { hotline: config.hotline, siteName: config.siteName },
    consultDraft: null,
    companiesIndustry: '',
    pendingTab: ''
  },

  onLaunch() {
    // 匿名访问统计，不阻塞首屏；失败静默忽略
    try { api.recordEvent('visit'); } catch (e) { /* ignore */ }
    api.loadSettings().then(settings => {
      this.globalData.settings = settings;
    }).catch(() => {});
  }
});
