const api = require('../../utils/api');
const fmt = require('../../utils/format');

const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function cnNumber(value) {
  if (/^\d+$/.test(value)) return Number(value);
  if (value === '十') return 10;
  const m = value.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? CN_NUM[m[1]] : 1) * 10 + (m[2] ? CN_NUM[m[2]] : 0);
  if (value.length === 1 && value in CN_NUM) return CN_NUM[value];
  return null;
}
function parseFloorNo(value) {
  const raw = String(value || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!raw) return null;
  if (/^(首层|地面层|大堂层)$/.test(raw)) return 1;
  const basement = raw.match(/^(?:B|负|地下)(.+)$/);
  if (basement) {
    const n = cnNumber(basement[1].replace(/[层楼F]$/, ''));
    return n === null ? null : -n;
  }
  const digits = raw.match(/-?\d+/);
  if (digits) return Number(digits[0]);
  return cnNumber(raw.replace(/[层楼F]$/, ''));
}
function floorText(no) {
  if (no === null || no === undefined) return '楼层待补充';
  return no < 0 ? 'B' + Math.abs(no) : no + 'F';
}
function floorNoOf(item) {
  const parsed = parseFloorNo(item.floor);
  return parsed === null ? (Number.isFinite(item.floorNo) ? item.floorNo : null) : parsed;
}
function roomText(item) {
  return [item.unit ? String(item.unit) + '单元' : '', item.room || ''].filter(Boolean).join(' ');
}
function towerText(item) { return item.tower ? String(item.tower) + '栋' : ''; }
function shortCompany(name) {
  const clean = String(name || '')
    .replace(/^(东莞市|东莞|广东省|广东|深圳市|深圳|广州市|广州)/, '')
    .replace(/[（(].*?[)）]/g, '')
    .replace(/(有限责任公司|股份有限公司|有限公司|集团)$/, '');
  return clean || name;
}
function isClusterCompany(item) {
  const tags = Array.isArray(item.tags) ? item.tags : [];
  return tags.indexOf('集群注册') >= 0 || String(item.address || '').indexOf('集群注册') >= 0;
}
function isOfficeCompany(item) {
  const status = item.tenancyStatus || '';
  if (status === 'office') return true;
  if (status === 'registered' || status === 'pending' || status === 'moved_out') return false;
  return !isClusterCompany(item);
}
function moneyLine(unit) {
  return [unit.area === null || unit.area === undefined ? '' : fmt.numberText(unit.area) + '㎡', unit.rent === null || unit.rent === undefined ? '' : fmt.numberText(unit.rent) + ' 元/㎡'].filter(Boolean).join(' · ');
}

Page({
  data: {
    loading: true,
    error: '',
    notFound: false,
    building: null,
    buildingInitial: '松',
    tabs: [],
    activeTower: '',
    showTabs: false,
    stats: { companies: null, vacant: 0, areaText: '—' },
    companyList: [],
    clusterCount: 0,
    floors: [],
    pending: [],
    popup: null
  },

  onLoad(options) {
    this.id = options && options.id ? decodeURIComponent(options.id) : '';
    this.tower = options && options.tower ? decodeURIComponent(options.tower) : '';
    this.loadData();
  },

  async loadData() {
    if (!this.id) { this.setData({ loading: false, notFound: true }); return; }
    this.setData({ loading: true, error: '', notFound: false });
    try {
      const [buildings, units, companies, listings] = await Promise.all([
        api.loadBuildings(), api.loadUnits(), api.loadCompanies(), api.loadListings().catch(() => [])
      ]);
      this.buildings = buildings; this.units = units; this.companies = companies; this.listings = listings;
      const building = buildings.find(b => b.id === this.id);
      if (!building) { this.setData({ loading: false, notFound: true }); return; }
      this.building = building;
      wx.setNavigationBarTitle({ title: building.name });
      this.compute();
      this.setData({ loading: false });
    } catch (error) {
      this.setData({ loading: false, error: error.message || '暂时无法读取楼栋资料，请稍后重试。' });
    }
  },

  compute() {
    const building = this.building;
    const matched = this.companies.filter(item => item.buildingId ? item.buildingId === building.id : fmt.sameBuilding(item.building, building.name));
    const office = matched.filter(isOfficeCompany);
    const clusterCount = matched.length - office.length;
    const allUnits = this.units.filter(u => u.buildingId === building.id && (u.status === 'vacant' || u.status === 'reserved'));
    const allVacant = allUnits.filter(u => u.status === 'vacant');

    const towerSet = new Set();
    office.forEach(c => { if (String(c.tower || '').trim()) towerSet.add(String(c.tower).trim()); });
    allUnits.forEach(u => { if (String(u.tower || '').trim()) towerSet.add(String(u.tower).trim()); });
    const towers = [...towerSet].sort((a, b) => a.localeCompare(b, 'zh', { numeric: true }));
    const untagged = office.some(c => !String(c.tower || '').trim()) || allUnits.some(u => !String(u.tower || '').trim());
    const tabs = [];
    if (towers.length >= 2 || (towers.length === 1 && untagged)) {
      towers.forEach(t => tabs.push({ value: t, label: t + '栋' }));
      if (untagged) tabs.push({ value: 'untagged', label: '未标栋' });
    }
    const showTabs = tabs.length > 0;
    let activeTower = this.tower && tabs.some(t => t.value === this.tower) ? this.tower : (showTabs ? tabs[0].value : '');
    this.setData({ tabs, activeTower, showTabs, building, buildingInitial: fmt.initial(building.name) });

    // 楼层与楼栋企业列表
    const inActiveTower = item => !showTabs || (String(item.tower || '').trim() || 'untagged') === activeTower;
    const companyInTower = office.filter(inActiveTower);
    const unitsInTower = allUnits.filter(inActiveTower);
    const floorsMap = new Map();
    const addFloor = (no) => {
      if (!floorsMap.has(no)) floorsMap.set(no, { no, label: floorText(no), companies: [], units: [] });
      return floorsMap.get(no);
    };
    const pending = [];
    companyInTower.forEach(c => {
      const no = floorNoOf(c);
      if (no === null) { pending.push(this.companyCell(c, !showTabs, true)); return; }
      addFloor(no).companies.push(c);
    });
    unitsInTower.forEach(u => {
      const no = floorNoOf(u);
      if (no !== null) addFloor(no).units.push(u);
    });
    const floors = [...floorsMap.values()].sort((a, b) => b.no - a.no).map(f => {
      const companies = f.companies.slice().sort((a, b) => String(a.room || '').localeCompare(String(b.room || ''), 'zh'));
      const units = f.units.slice().sort((a, b) => String(a.room || '').localeCompare(String(b.room || ''), 'zh'));
      return {
        no: f.no,
        label: f.label,
        total: companies.length + units.length,
        cells: companies.map(c => ({
          key: 'c-' + c.id, kind: 'company', id: c.id, cls: 'occupied',
          main: shortCompany(c.name),
          meta: [roomText(c), c.industry].filter(Boolean).join(' · ') || '登记企业'
        })).concat(units.map(u => ({
          key: 'u-' + u.id, kind: 'unit', id: u.id,
          cls: u.status + (u.listingId ? ' from-listing' : ''),
          flag: u.listingId ? '在租' : '',
          main: roomText(u) || '整层',
          meta: moneyLine(u) || (u.status === 'reserved' ? '预留' : '空置')
        })))
      };
    });

    const list = companyInTower.slice().sort((a, b) => {
      const fa = floorNoOf(a), fb = floorNoOf(b);
      if (fa !== fb) return (fb === null ? -1 : fa === null ? 1 : fb - fa);
      return String(a.room || '').localeCompare(String(b.room || ''), 'zh');
    }).map(c => {
      const no = floorNoOf(c);
      return Object.assign(this.companyCell(c, !showTabs, false), {
        meta: [!showTabs ? towerText(c) : '', no === null ? '楼层待补充' : floorText(no), roomText(c), c.industry].filter(Boolean).join(' · ')
      });
    });

    this.setData({
      stats: { companies: office.length, vacant: allVacant.length, areaText: fmt.areaText(allVacant) },
      companyList: list,
      clusterCount,
      floors,
      pending
    });
  },

  companyCell(c, showTower, pendingOnly) {
    const no = floorNoOf(c);
    return {
      key: 'c-' + c.id,
      kind: 'company',
      id: c.id,
      name: c.name,
      main: shortCompany(c.name),
      meta: [showTower ? towerText(c) : '', no === null ? '楼层待补充' : floorText(no), roomText(c), c.industry].filter(Boolean).join(' · ')
    };
  },

  switchTower(e) {
    const tower = e.currentTarget.dataset.tower || '';
    this.tower = tower;
    this.compute();
  },

  onCellTap(e) {
    const kind = e.currentTarget.dataset.kind;
    const id = e.currentTarget.dataset.id;
    const building = this.building;
    if (!building) return;
    if (kind === 'company') {
      const c = this.companies.find(x => x.id === id);
      if (!c) return;
      const facts = [
        ['楼层房号', [towerText(c), c.floor, roomText(c)].filter(Boolean).join(' · ')],
        ['所属行业', c.industry],
        ['经营状态', c.status],
        ['人员规模', c.size]
      ].filter(([, v]) => v);
      this.setData({
        popup: {
          kind: 'company', id: c.id, badge: '登记企业', badgeCls: 'occupied',
          title: c.name, facts, tags: (c.tags || []).slice(0, 4),
          primaryText: '查看企业资料', secondaryText: '', listing: null
        }
      });
      return;
    }
    const unit = this.units.find(x => x.id === id);
    if (!unit) return;
    const facts = [
      ['栋 / 单元', [towerText(unit), unit.unit ? String(unit.unit) + '单元' : ''].filter(Boolean).join(' ') || '不分栋'],
      ['楼层', floorText(parseFloorNo(unit.floor))],
      ['房号', unit.room || '整层'],
      ['面积', unit.area === null || unit.area === undefined ? '' : fmt.numberText(unit.area) + '㎡'],
      ['租金', unit.rent === null || unit.rent === undefined ? '面议' : fmt.numberText(unit.rent) + ' 元/㎡·月'],
      ['物业费', unit.fee === null || unit.fee === undefined ? '面议' : fmt.numberText(unit.fee) + ' 元/㎡·月'],
      ['朝向', unit.orientation],
      ['装修', unit.decoration]
    ].filter(([, v]) => v);
    const linked = unit.listingId ? (this.listings || []).find(l => l.id === unit.listingId) : null;
    this.setData({
      popup: {
        kind: 'unit', id: unit.id,
        badge: unit.status === 'reserved' ? '预留' : '空置', badgeCls: unit.status,
        title: building.name + ' · ' + [towerText(unit), floorText(parseFloorNo(unit.floor)), roomText(unit)].filter(Boolean).join(' · '),
        facts,
        note: unit.note || '',
        tags: [],
        listing: linked ? { id: linked.id, title: linked.title, listingCode: linked.listingCode } : null,
        primaryText: linked ? '查看房源详情' : '预约看这套办公室',
        secondaryText: linked ? '咨询' : '',
        unitId: unit.id
      }
    });
  },

  closePopup() { this.setData({ popup: null }); },
  noop() {},

  popupPrimary() {
    const p = this.data.popup;
    if (!p) return;
    if (p.kind === 'company') { this.goCompany(p.id); return; }
    if (p.listing) { wx.navigateTo({ url: '/pages/listing/listing?id=' + encodeURIComponent(p.listing.id) }); return; }
    this.consultUnit(p.unitId);
  },
  popupSecondary() {
    const p = this.data.popup;
    if (!p) return;
    if (p.kind === 'company') return;
    if (p.listing) this.consultUnit(p.unitId);
  },
  consultUnit(unitId) {
    const building = this.building;
    const unit = this.units.find(u => u.id === unitId);
    if (!building) return;
    const target = unit ? [towerText(unit), floorText(parseFloorNo(unit.floor)), roomText(unit) || '（整层）'].filter(Boolean).join(' · ') : '整栋';
    const content = unit
      ? `我想了解「${building.name}」${target} 的空置办公室${unit.area ? `（${fmt.numberText(unit.area)}㎡）` : ''}，请招商顾问与我联系。`
      : `我想了解「${building.name}」的办公室，请招商顾问与我联系。`;
    this.setData({ popup: null });
    getApp().globalData.consultDraft = { type: '其他问题', content };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  consultBuilding() {
    const building = this.building;
    if (!building) return;
    const vacant = this.units.filter(u => u.buildingId === building.id && u.status === 'vacant');
    const summary = vacant.length ? `（现有 ${vacant.length} 套空置，合计 ${fmt.areaText(vacant)}）` : '';
    getApp().globalData.consultDraft = {
      type: '其他问题',
      content: `我想了解「${building.name}」的办公室${summary}，请招商顾问与我联系。`
    };
    wx.navigateTo({ url: '/pages/consult/consult' });
  },
  goCompany(id) {
    this.setData({ popup: null });
    if (id) wx.navigateTo({ url: '/pages/company/company?id=' + encodeURIComponent(id) });
  },
  reload() { this.loadData(); },
  onShareAppMessage() {
    const b = this.data.building;
    return {
      title: b ? b.name + ' · 楼层导览' : '松山湖楼栋导览',
      path: '/pages/building/building?id=' + encodeURIComponent(this.id || '')
    };
  }
});
