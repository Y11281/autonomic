// 本页所有公开文案与数据在此维护。这里的数字均为独立仿真/资产口径，不是现场产能。
export const brand = {
  name: '智能仓储数字孪生系统',
  city: '',
  founder: 'Super Code Y',
  phone: '',
  experience: '',
};
export const credit = { label: 'Template by VibeFather', href: 'https://vibefather.ai/t/industrial-manufacturing-company-website' };
export const nav = [
  { label: '能力', href: '#capabilities' }, { label: '设备', href: '#equipment' },
  { label: '工艺推演', href: '#estimator' }, { label: '场景', href: '#case-studies' },
  { label: '项目联系', href: '#rfq' },
];
export const header = { cta: { label: '了解项目', href: '#rfq' }, callLabel: '查看项目联系说明', menuOpen: '打开菜单', menuClose: '关闭菜单' };
export const hero = {
  image: { src: 'images/hero-twin.webp', alt: '智能仓储系统的数据大屏与三维仿真工厂；现场 PLC 未接入' },
  eyebrow: '独立运行时 / 三维工厂 / 同一仿真帧', title: '让仓储工艺，\n看得见。',
  body: '从纸箱进料、机器人整层码垛，到缠膜、转盘与叉车上架。Super Code Y 负责的项目将整厂三维、PLC 行为和物理仿真接入同一套可复核的数字孪生初版。',
  primaryCta: { label: '查看工艺能力', href: '#capabilities' }, secondaryCta: { label: '推演工艺路径', href: '#estimator' },
  proof: ['353 场景实例', '177 可解析 GLB', '四视图 · 同一仿真帧'],
  scope: '独立仿真初版 · 现场 PLC 未接入',
};
export type CapabilityIcon = 'ruler' | 'cog' | 'wrench' | 'layers';
export const capabilities = {
  eyebrow: 'CAPABILITIES', title: '一套工厂，四个可核对的层。', quoteLink: '查看场景 →', quoteHref: '#case-studies',
  cards: [
    { icon:'layers' as CapabilityIcon, name:'完整三维工厂', tolerance:'353 实例 · 177 GLB', detail:'货架、输送、码垛与搬运设备在同一场景；可从总览进入局部。', materials:['布局 manifest','资产目录','设备定位'] },
    { icon:'cog' as CapabilityIcon, name:'内置仿真驱动', tolerance:'PLC + 行为 + Jolt', detail:'状态来自统一仿真帧；暂停时工艺不会按墙钟偷偷前进。', materials:['关节','传感器','灯与安全件'] },
    { icon:'ruler' as CapabilityIcon, name:'箱到货架主线', tolerance:'5 箱/层 × 3 层/托', detail:'两排成层，机器人整层抓取，满托经缠膜、转盘、lane 进入货架。', materials:['柔性线','8 链组层','上架叉车'] },
    { icon:'wrench' as CapabilityIcon, name:'安全与协议边界', tolerance:'SIM 已验证 · 现场待接', detail:'审计、断线/stale 与单写者控制已在仿真系统内；现场地址表仍为空。', materials:['Modbus TCP','OPC UA','loopback 验证'] },
  ],
};
export const equipment = {
  eyebrow:'EQUIPMENT', title:'每台设备，作用要说准。',
  columns:['设备 / 实例','工艺角色','仿真信号 / 结构','已核范围','说明'],
  tableCaption:'数字孪生仿真设备、工艺与证据口径',
  rows:[
    { machine:'六轴机器人 · pt_160', travel:'整层拾取 / 放置', source:'ArmCmd / ArmExec', tolerance:'5 箱/层', note:'两排合一层；3 层完成一托' },
    { machine:'链转移 · pt_151', travel:'排箱横移组层', source:'Shift / ShiftSpeed', tolerance:'8 链', note:'精修变体；需与7链分别验收' },
    { machine:'链转移 · pt_179', travel:'空托横向转入码垛站', source:'PalletLift / PalletXfer', tolerance:'7 链', note:'保留原几何并单独复核' },
    { machine:'缠膜机 · pt_208', travel:'满托缠膜', source:'WrapStart / WrapDone', tolerance:'单元载荷', note:'托盘和箱体合成单元' },
    { machine:'转盘 / lane · pt_209/210', travel:'转向与叉取位暂存', source:'TurnDone / LaneFull', tolerance:'转向 -90°', note:'完成后上架叉车获准启动' },
    { machine:'上架叉车 · pt_216', travel:'满托 lane → 货架', source:'Truck.Step / RackFork', tolerance:'12 趟故事', note:'模型类别 agv；职能是上架叉车' },
  ],
  note:'以上为项目仿真语义与一段完整故事，不代表现场设备清单、产能或生产验收。',
  image:{ src:'images/scene-lines.webp', alt:'项目仿真工厂总览，含辊道和围栏设备' },
};
export type EstimatorProcessId = 'infeed' | 'row' | 'pallet' | 'outfeed' | 'rack';
export type EstimatorFinishId = 'main' | 'supply';
export type EstimatorMaterialId = 'sim';
export const estimator = {
  eyebrow:'PROCESS EXPLORER', title:'沿真实工艺走一遍。',
  processes:[{id:'infeed',label:'箱源 / 进料',baseDays:0},{id:'row',label:'排箱组层',baseDays:1},{id:'pallet',label:'机器人码垛',baseDays:2},{id:'outfeed',label:'缠膜 / 转盘 / lane',baseDays:3},{id:'rack',label:'叉车上架',baseDays:4}] as const,
  quantityTiers:[{qty:1,days:0},{qty:2,days:0},{qty:3,days:0}] as const,
  finishes:[{id:'main',label:'箱流主线',days:0},{id:'supply',label:'空托补给',days:0}] as const,
  materials:[{id:'sim',label:'独立仿真帧',multiplier:1}] as const,
  defaults:{process:'infeed',material:'sim',finish:'main',qty:1},
  steps:[
    { id:'infeed',title:'箱源 / 柔性线',detail:'箱源许可与进料联锁决定箱体进入时间。',signal:'LoadFlex / FlexFull' },
    { id:'row',title:'转向、排箱与组层',detail:'2 箱直行 + 3 箱转向；两排组成 5 箱一层。',signal:'RowPacked / Shift / LayerReady' },
    { id:'pallet',title:'机器人整层码垛',detail:'六轴机器人整层拾取与放置，3 层形成 15 箱一托。',signal:'ArmCmd / Main.Step' },
    { id:'outfeed',title:'缠膜、转盘、lane',detail:'满托缠膜后转向，进入 lane 等待叉取许可。',signal:'WrapDone / TurnDone / LaneFull' },
    { id:'rack',title:'上架叉车',detail:'满托从 lane 进入货架；以 Step30 放托为完成判据。',signal:'Truck.Step / RackFork' },
  ],
  supply:['空托堆','供给叉车','托盘分发机','码垛站'],
  labels:{process:'工艺阶段',material:'数据源',finish:'路径',quantity:'层数',unit:'层',days:'当前阶段',priceBand:'关键证据',perPiece:'',range:'–',cta:'查看设备分工'},
  disclaimer:'交互仅演示已验证的工艺逻辑，不连接现场、不会计算真实生产节拍。',ctaHref:'#equipment',
};
export const caseStudies = {
  eyebrow:'SCENES', title:'一座工厂，三种观察角度。', quoteLink:'查看系统界面 →',quoteHref:'#quality',
  cards:[
    {name:'总览驾驶舱',image:{src:'images/scene-warehouse.webp',alt:'总览驾驶舱里的整厂场景'},spec:'353 场景实例 · 统一仿真帧',story:'从货架到围栏中的码垛工位，先看全局，再定位设备和箱流。'},
    {name:'设备与机器人近景',image:{src:'images/scene-robot.webp',alt:'仿真系统中机器人与设备近景'},spec:'整层拾取 · 链转移组层',story:'观察机械臂、输送与搬运设备如何在同一帧驱动下工作。'},
    {name:'运行数据大屏',image:{src:'images/screen-datawall.webp',alt:'数据大屏，包含现场 PLC 未接入状态'},spec:'仿真指标 · 数据质量标识',story:'指标仅来自仿真和统一后端；页面明示现场 PLC 尚未接入。'},
  ],
};
export type IndustryIcon = 'scanLine' | 'cog' | 'gauge' | 'package';
export const industries = {eyebrow:'VIEW MODES',tiles:[
  {icon:'scanLine' as IndustryIcon,name:'总览',line:'整厂三维与设备定位'},
  {icon:'cog' as IndustryIcon,name:'巡检',line:'第一人称工厂动线；进入需手动触发'},
  {icon:'gauge' as IndustryIcon,name:'管控',line:'设备、标签、告警与受控操作'},
  {icon:'package' as IndustryIcon,name:'数据大屏',line:'仿真指标、质量与事件'},
]};
export const quality={
 eyebrow:'VERIFIED SCOPE',tag:'已验证：仿真初版',image:{src:'images/screen-control.webp',alt:'设备管控界面，设备列表与仿真标签'},
 items:['独立构建与运行时来源核验','四视图共享同一时钟和仿真帧','177/177 模型结构可解析','设备同钟位置与方向有复核证据','现场 PLC 地址仍为空，loopback 不是现场联网'],
};
export type RfqNeedById = 'asap' | 'two-weeks' | 'scheduled';
export const rfq={
 eyebrow:'PROJECT CONTACT',title:'把讨论，落到可核对的资料。',aside:{promise:'此处为本地方案登记示例，不会向负责人发送数据。',callLabel:'负责人'},
 fields:{name:'称呼',company:'单位 / 团队',email:'联系邮箱（可选）',phone:'电话（可选）',description:'想讨论的场景与问题',material:'关注视图',finish:'接入阶段',quantity:'涉及设备数量（可选）',attachment:'附件演示',needBy:'希望先讨论'},
 placeholders:{name:'您的称呼',company:'团队名称',email:'可留空，不会发送',phone:'可留空',description:'例如：先复核箱到货架的主工艺，再讨论现场只读接入',quantity:'如 12'},
 errors:{required:'请填写此项。',email:'邮箱格式不正确。',quantity:'请输入大于等于1的整数。'},
 upload:{idle:'添加示例资料（仅演示）',sample:'process-map-demo.pdf · 示例',note:'演示附件：不读取本地文件，也不会上传。',removeLabel:'移除示例附件'},
 needBy:[{id:'asap',label:'方案评审'},{id:'two-weeks',label:'现场只读准备'},{id:'scheduled',label:'后续试点讨论'}] as const,
 submit:'保存本地方案记录',success:{title:(name:string)=>`已在此浏览器保存，${name}。`,body:'这是本地交互演示；未发送给 Super Code Y，也不构成正式项目联系。',again:'再记录一条'},
};
export const careers={eyebrow:'NEXT STEPS',title:'从仿真走向现场，先过证据门。',roles:[
  {title:'方案评审',line:'复核设备职能、工艺主线和四视图；冻结讨论范围。',chips:['现有仿真','可立即审阅']},
  {title:'现场只读验证',line:'取得真实地址表，验证数据质量、断线和对账；尚未完成。',chips:['真实地址待提供','只读优先']},
  {title:'受控试点评估',line:'证书、角色、审计与现场读→写→读通过后，再讨论写通。',chips:['后续阶段','不跳过验收']},
],note:'项目负责人：Super Code Y。本站不提供招聘或真实电话联系。',link:'了解项目边界 →',linkHref:'#quality'};
export const footerColumns=[{title:'导航',links:nav.filter(x=>x.href!=='#rfq')},{title:'说明',lines:['项目为工业级忠实仿真初版，非现场 PLC 在线生产系统。','示例网页仅展示项目资料；无表单提交、无外部 API。']}];
export const footer={address:'地点未提供，不展示虚构地址',phone:'联系电话未提供',hours:'站内交互为本地演示',columns:footerColumns};
export const mobileBar={call:{label:'项目边界',href:'#quality'},rfq:{label:'本地记录',href:'#rfq'}};
export const skipLink = '跳转到内容';
export const demoFormNote = '演示表单：只保存在此浏览器，不向任何人发送。';
export const estimatorUi = {hint:'点击工艺节点，查看同一仿真故事的下一步',main:'主线',supply:'空托补给支线',stage:'仿真工艺阶段',signal:'可核对信号',progress:'工艺进度',prev:'上一步',next:'下一步',deviceCta:'查看设备分工'};
export const localNotice = '本地静态网站不提供真实提交、附件上传或联系人资料收集。请勿输入敏感图纸或真实联系方式。';
