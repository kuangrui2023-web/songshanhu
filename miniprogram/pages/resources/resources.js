Page({
  data: {
    types: [
      { title: '政策资金', detail: '高新申报、专精特新、租金补贴、设备补贴等政策咨询与申报协助' },
      { title: '产业载体', detail: '写字楼、研发办公、厂房与仓储空间匹配，协助对接园区与载体方' },
      { title: '投融资对接', detail: '对接产业基金、金融机构与园区投招联动资源' },
      { title: '人才服务', detail: '人才招聘、落户、住房与人才政策咨询' },
      { title: '供应链资源', detail: '上下游供需对接、采购与项目合作线索登记' }
    ]
  },
  onShareAppMessage() { return { title: '松山湖产业资源与落地服务', path: '/pages/resources/resources' }; },
  submitNeed() {
    getApp().globalData.consultDraft = {
      type: '其他问题',
      content: '我想咨询产业资源对接服务。\n企业/团队：\n需求类型（政策 / 资金 / 人才 / 供应链 / 场地）：\n具体需求：\n计划落地时间：'
    };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  findListing() { wx.switchTab({ url: '/pages/home/home' }); }
});
