/* ============================================================
   仓镜 WareTwin — 3D STORY（真实运行时烘焙重放）
   · 货物/设备/关节/整机位姿全部来自 viewer 的忠实运行时 twin-runtime 逐帧烘焙（SHOW3D）；
   · 比例与坐标取自 manifest（PLACE 76 + 缺失原型 11）；
   · 滚动进度 = 真实仿真时间 0..112s；回滚即倒放。
   ============================================================ */
var PHASES=[
 {n:'01',side:'left', t:'柔性线进料 · 初始状态', d:'首帧 1053 件货物与真实流水线同框：箱体沿柔性线进料，两排箱开始排队、组层。画面与坐标数据全部来自真实仿真运行时。', sigs:['FlexRun','LoadFlex'], src:{cls:'r',txt:'真实运行时烘焙'}, t0:0, t1:6.93},
 {n:'02',side:'right',t:'缠膜启动 · 排箱组层', d:'6.93 s WrapStart 启动缠膜（18 rpm、60% overlap）；链转移顶升横移，将两排共 5 箱合成一层。', sigs:['WrapStart','RowPacked','Shift','LayerReady'], src:{cls:'r',txt:'真实运行时烘焙'}, t0:6.93, t1:10.23},
 {n:'03',side:'left', t:'供给叉车第①趟补空托', d:'供给叉车从地面堆叉取空托送入发盘机（7.03 → 20.55 s），发托机逐张分发到码垛站。', sigs:['Supply.Step','PalletReady','DispBusy'], src:{cls:'r',txt:'真实运行时烘焙'}, t0:10.23, t1:23.98},
 {n:'04',side:'right',t:'机器人整层码垛', d:'六轴机器人整层拾取与放置：Pick 23.98 s → Place 25.23 s → 27.47 s 回位；3 层共 15 箱形成一托。', sigs:['ArmCmd','Main.Step'], src:{cls:'r',txt:'真实运行时烘焙'}, t0:23.98, t1:27.47},
 {n:'05',side:'left', t:'缠膜进行中', d:'缠膜臂随拖架连续往复爬升/下降，膜箱顶面逐帧变化；38.08 s WrapDone 完成合成单元载荷。', sigs:['WrapStart','WrapDone'], src:{cls:'r',txt:'真实运行时烘焙'}, t0:27.47, t1:38.08},
 {n:'06',side:'right',t:'出料 · 转盘 -90° · lane', d:'满托离开缠膜机到 TurnEye（47.63 s），静置 1.2 s 后 TurnCmd=-90（48.83 s），50.83 s 到位进 lane，56.82 s LaneFull。', sigs:['WrapDone','TurnCmd','TurnDone','LaneFull'], src:{cls:'r',txt:'真实运行时烘焙'}, t0:38.08, t1:56.82},
 {n:'07',side:'left', t:'上架叉车出发 · 拾取', d:'LaneFull 请求上架叉车（Truck.Step 0→5/6→12/14/16），叉车从 home 出发进入 lane 拾取位。', sigs:['Truck.Step','LaneFull'], src:{cls:'r',txt:'真实运行时烘焙'}, t0:56.82, t1:79.37},
 {n:'08',side:'right',t:'升叉 · 入架放托 · 回程', d:'79.37 s 进入 Step20 升叉；93.88 s Step30 降叉放托；109.58 s 回 home。一段完整故事，落在同一仿真帧里。', sigs:['Truck.Step','RackFork'], src:{cls:'r',txt:'真实运行时烘焙'}, t0:79.37, t1:109.58}
];

/* phase overlay cards */
var track=$('#phase-track'), pcL=$('#pc-left'), pcR=$('#pc-right');
PHASES.forEach(function(){var d=document.createElement('div');d.className='pt';d.innerHTML='<i></i>';track.appendChild(d)});
var trackFills=track.querySelectorAll('.pt i');
function cardHTML(p){
  return '<div class="pn mono"><i></i><b>['+p.n+']</b><span>'+p.src.txt+'</span></div>'+
    '<h3>'+p.t+'</h3><p>'+p.d+'</p>'+
    (p.sigs.length?'<div class="sigs">'+p.sigs.map(function(s){return '<span>'+s+'</span>'}).join('')+'</div>':'');
}
function setPhase(i){
  var p=PHASES[i]; if(!p)return;
  var el=p.side==='left'?pcL:pcR, other=p.side==='left'?pcR:pcL;
  other.classList.remove('on');
  el.innerHTML=cardHTML(p);
  el.classList.add('on');
  $('#phase-readout').textContent='PHASE '+p.n+' / 08';
}
var curPhase=-1;

/* ---------- renderer ---------- */
var canvas=$('#twin-canvas');
var renderer;
try{
  renderer=new THREE.WebGLRenderer({canvas:canvas,antialias:true,alpha:false,powerPreference:'high-performance'});
}catch(err){ canvas.style.display='none'; return; }
renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5));
renderer.outputColorSpace=THREE.SRGBColorSpace;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.05;
renderer.shadowMap.enabled=true;
renderer.shadowMap.type=THREE.PCFSoftShadowMap;

var scene=new THREE.Scene();
scene.background=new THREE.Color(0xEDEBE6);
scene.fog=new THREE.Fog(0xEDEBE6,150,380);

var camera=new THREE.PerspectiveCamera(50,1,.1,500);

/* lights */
scene.add(new THREE.HemisphereLight(0xFFFFFF,0x9AA0AA,1.05));
var sun=new THREE.DirectionalLight(0xFFF6E8,1.55);
sun.position.set(-30,60,42); sun.castShadow=true;
sun.shadow.mapSize.set(1536,1536);
sun.shadow.camera.left=-60; sun.shadow.camera.right=60;
sun.shadow.camera.top=45; sun.shadow.camera.bottom=-45;
sun.shadow.camera.far=180; sun.shadow.bias=-0.0007;
scene.add(sun);
var fill=new THREE.DirectionalLight(0xDCE6FF,.42); fill.position.set(50,26,-38); scene.add(fill);

function mat(color,opts){return new THREE.MeshStandardMaterial(Object.assign({color:color,roughness:.82,metalness:.06},opts||{}))}
var M={
  ground:mat(0xE3E0D9,{roughness:.96,metalness:0}),
  wall:mat(0xEAE7E1,{roughness:.88,metalness:0}),
  wallDark:mat(0xCBC8C2,{roughness:.9,metalness:0}),
  dark:mat(0x23262B,{roughness:.72,metalness:.24}),
  white:mat(0xF2F0EB,{roughness:.62,metalness:.1})
};
function box(w,h,d,m){var g=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);return g}
function cyl(r1,r2,h,m,seg){var g=new THREE.Mesh(new THREE.CylinderGeometry(r1,r2,h,seg||22),m);return g}

/* ground + warehouse shell（真实布局：西墙 x=-24.5 带月台门洞） */
var ground=box(360,1,220,M.ground); ground.position.set(20,-.5,0); ground.receiveShadow=true; scene.add(ground);
(function buildShell(){
  function wall(w,h,dm,x,y,z,m){var b=box(w,h,dm,m||M.wall);b.position.set(x,y,z);b.receiveShadow=true;scene.add(b);return b}
  wall(1.2,9,15,-24.5,4.5,-8.5);
  wall(1.2,9,12,-24.5,4.5,8.5);
  wall(1.2,3.2,6,-24.5,7.4,0);
  wall(62,9,1.2,5,4.5,-16);
  wall(62,9,1.2,5,4.5,14.5);
  wall(1.2,9,32,36,4.5,-0.7);
  [-20,-10,0,10,20,30].forEach(function(x){
    wall(1,9,1,x,4.5,14.0,M.wallDark); wall(1,9,1,x,4.5,-15.5,M.wallDark);
    var sl=box(2.2,.3,26,M.white); sl.position.set(x,9.2,-0.7); scene.add(sl);
  });
  [-2.9,2.9].forEach(function(sz){var fr=box(1.5,4.6,.3,M.dark); fr.position.set(-24.5,2.3,sz); scene.add(fr)});
  var lin=box(1.5,.3,6.1,M.dark); lin.position.set(-24.5,5.15,0); scene.add(lin);
  var dp=box(7,1.25,10,M.wall); dp.position.set(-21.4,.62,0); dp.receiveShadow=true; scene.add(dp);
})();

/* ============ GLB 加载（模型与原型来自真实项目 catalog） ============ */
var MODELS={};
function decodeB64(b64){
  var bin=atob(b64), n=bin.length, buf=new Uint8Array(n);
  for(var i=0;i<n;i++){buf[i]=bin.charCodeAt(i)}
  return buf.buffer;
}
function loadGLB(key){
  return new Promise(function(res){
    try{
      new GLTFLoader().parse(decodeB64(GLB_B64[key]),'',function(g){res(g.scene)},function(e){console.error('GLBF '+key+': '+String(e&&e.message||e));res(null)});
    }catch(e){console.error('GLBE '+key+': '+String(e&&e.message||e));res(null)}
  });
}
var CAST={box:1,pallet:1,roller:1,flex:1,chain:1,robot:1,wrapper:1,turntable:1,agv:1,rack:1,
  dispenser:1,diverter:1,blade:1,gate:1,platform:1,stairs:1};
function prepClone(root,key){
  var c=root.clone(true);
  c.traverse(function(o){
    if(o.isMesh){
      o.castShadow=!!CAST[key];
      o.receiveShadow=(key==='roller'||key==='chain'||key==='flex'||key==='pallet');
    }
  });
  return c;
}
function place(model,x,y,z,ry,sx,sy,sz){
  var root=MODELS[model]; if(!root){return null}
  var c=prepClone(root,model);
  c.position.set(x,y,z);
  c.rotation.y=ry||0;
  if(sx!==undefined&&(sx!==1||sy!==1||sz!==1)){c.scale.set(sx,sy,sz)}
  scene.add(c); return c;
}
function nodeIn(root,name){
  var hit=null;
  if(!root)return null;
  root.traverse(function(o){ if(!hit&&o.name===name)hit=o });
  return hit;
}

/* ============ 数据解码 ============ */
var D=SHOW3D;
var FPS=D.meta.fps, NS=D.meta.n, TEND=D.meta.tEnd;
function decU8(b64){var bin=atob(b64),n=bin.length,u=new Uint8Array(n);for(var i=0;i<n;i++)u[i]=bin.charCodeAt(i);return u;}
function decI16(b64){return new Int16Array(decU8(b64).buffer);}
function decF32(b64){return new Float32Array(decU8(b64).buffer);}

Object.keys(D.links).forEach(function(id){
  var L=D.links[id];
  L.buf=decI16(L.data); delete L.data;
  L.names=L.names||[];
});
D.cargoDynamic.forEach(function(it){ it.buf=decI16(it.data); delete it.data; });

/* 货物/托盘几何：与 viewer cargo.ts 同一套 cargoBoxMesh / palletMesh */
function geoFrom(g){
  var geom=new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(decF32(g.p),3));
  geom.setAttribute('normal', new THREE.BufferAttribute(decF32(g.n),3));
  geom.setAttribute('uv', new THREE.BufferAttribute(decF32(g.u),2));
  geom.setIndex(new THREE.BufferAttribute(new Uint16Array(decU8(g.idx).buffer),1));
  geom.computeBoundingSphere();
  return geom;
}
var texLoader=new THREE.TextureLoader();
function tex(dataUri, srgb){
  var t=texLoader.load(dataUri);
  t.colorSpace=srgb?THREE.SRGBColorSpace:THREE.NoColorSpace;
  t.flipY=false; t.needsUpdate=true;
  return t;
}
var boxMat=new THREE.MeshStandardMaterial({
  map:tex(D.tex.boxMap,true), normalMap:tex(D.tex.boxNormal,false),
  normalScale:new THREE.Vector2(1,-1), roughnessMap:tex(D.tex.boxRough,false),
  color:0xffffff, roughness:1, metalness:0
});
var palMat=new THREE.MeshStandardMaterial({
  map:tex(D.tex.palMap,true), normalMap:tex(D.tex.palNormal,false),
  normalScale:new THREE.Vector2(1,-1), roughnessMap:tex(D.tex.palRough,false),
  color:0xffffff, roughness:1, metalness:0
});
var filmMat=new THREE.MeshStandardMaterial({
  color:0xffffff, roughness:0.18, metalness:0,
  transparent:true, opacity:0.42, depthWrite:false, side:THREE.DoubleSide
});
function filmGeometry(){
  var positions=[], normals=[];
  function side(normal, axis){
    var cx=normal[0]*0.5, cy=normal[1]*0.5, cz=normal[2]*0.5;
    function corner(u, y){ return [cx+axis[0]*0.5*u, y*0.5, cz+axis[2]*0.5*u]; }
    var a=corner(-1,-1), b=corner(1,-1), c=corner(1,1), d=corner(-1,1);
    [a,b,c,a,c,d].forEach(function(v){ positions.push(v[0],v[1],v[2]); normals.push(normal[0],normal[1],normal[2]); });
  }
  side([1,0,0],[0,0,-1]); side([0,0,-1],[-1,0,0]); side([-1,0,0],[0,0,1]); side([0,0,1],[1,0,0]);
  var g=new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions,3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals,3));
  return g;
}

/* ============ 场景搭建 ============ */
var dyn={};
var cargoById={};
var boxBatch=null, palBatch=null, filmBatch=null, dressList=null;

function mkBatch(geom, material, cap, shadows){
  var mesh=new THREE.InstancedMesh(geom, material, Math.max(1,cap));
  mesh.name='qt';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor=new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1,cap)*3).fill(1),3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled=false;
  mesh.count=Math.max(1,cap);
  if(shadows){ mesh.castShadow=true; mesh.receiveShadow=true; }
  scene.add(mesh);
  return mesh;
}

var m4=new THREE.Matrix4(), q4=new THREE.Quaternion(), v3=new THREE.Vector3(), sc3=new THREE.Vector3(), col4=new THREE.Color();
var m4b=new THREE.Matrix4(), m4c=new THREE.Matrix4();
var ZERO_M4=new THREE.Matrix4().makeScale(0,0,0);

function buildWorld(){
  /* 静态摆放：PLACE 全部（76 结构 + 缺失原型的 11 个补充行） */
  PLACE.forEach(function(r){
    place(r[0],r[1],r[2],r[3],r[4],r[5],r[6],r[7]);
  });
  /* 设备实例根：按位置匹配 devPos 到场景里的对象（用于关节/整机位姿回写） */
  dyn.roots={};
  var placed=[];
  scene.traverse(function(o){ if(o.parent===scene) placed.push(o); });
  Object.keys(D.devPos).forEach(function(id){
    var p=D.devPos[id];
    for(var i=0;i<placed.length;i++){
      var o=placed[i];
      if(Math.abs(o.position.x-p[0])<0.03 && Math.abs(o.position.z-p[2])<0.03){
        dyn.roots[id]=o; break;
      }
    }
  });
  /* 关节 link 节点绑定：
     常量 link 不写——原型 GLB 自带作者摆好的 rest 位（写 catalog 绝对位姿会被 root 缩放带偏）；
     动态 link 只写「相对第 0 帧的增量」，同样是避免 catalog 绝对量乘上被缩放的原型。 */
  Object.keys(D.links).forEach(function(id){
    var L=D.links[id], root=dyn.roots[id];
    L.nodes={}; L.rest={}; L.ref={};
    if(!root) return;
    L.names.forEach(function(nm){ var n=nodeIn(root,nm); if(n) L.nodes[nm]=n; });
    var b=L.buf, ps=L.pscale;
    L.names.forEach(function(nm,j){
      L.ref[nm]=[
        b[j*7]/ps, b[j*7+1]/ps, b[j*7+2]/ps,
        b[j*7+3]/32767, b[j*7+4]/32767, b[j*7+5]/32767, b[j*7+6]/32767
      ];
      var n=L.nodes[nm];
      if(n) L.rest[nm]={p:n.position.clone(), q:n.quaternion.clone()};
    });
  });

  /* 货物：InstancedMesh（与 viewer cargo 同口径：kind0 箱 / kind1 托盘） */
  var capBox=0, capPal=0;
  D.cargoStatic.forEach(function(r){ if(r[1]===1)capPal++; else capBox++; });
  D.cargoDynamic.forEach(function(it){ if(it.kind===1)capPal++; else capBox++; });
  boxBatch=mkBatch(geoFrom(D.geo.box), boxMat, capBox, true);
  palBatch=mkBatch(geoFrom(D.geo.pallet), palMat, capPal, true);
  var slotBox=0, slotPal=0;
  function nextSlot(kind){ return kind===1 ? slotPal++ : slotBox++; }
  function batchOf(kind){ return kind===1 ? palBatch : boxBatch; }
  cargoById={};
  D.cargoStatic.forEach(function(r){
    var id=r[0], kind=r[1];
    var slot=nextSlot(kind);
    v3.set(r[8],r[9],r[10]); q4.set(r[11],r[12],r[13],r[14]);
    if(kind===1) sc3.set(1,1,1); else sc3.set(r[2]*2, r[3]*2, r[4]*2);
    m4.compose(v3,q4,sc3);
    batchOf(kind).setMatrixAt(slot, m4);
    col4.setRGB(r[5],r[6],r[7], THREE.SRGBColorSpace);
    batchOf(kind).setColorAt(slot, col4);
    cargoById[id]={kind:kind, slot:slot, x:r[8],y:r[9],z:r[10],qx:r[11],qy:r[12],qz:r[13],qw:r[14]};
  });
  D.cargoDynamic.forEach(function(it){
    var slot=nextSlot(it.kind);
    it.slot=slot;
    it.sx=it.kind===1?1:it.half[0]*2;
    it.sy=it.kind===1?1:it.half[1]*2;
    it.sz=it.kind===1?1:it.half[2]*2;
    col4.setRGB(it.color[0],it.color[1],it.color[2], THREE.SRGBColorSpace);
    batchOf(it.kind).setColorAt(slot, col4);
    cargoById[it.id]=it;
  });
  boxBatch.instanceColor.needsUpdate=true;
  palBatch.instanceColor.needsUpdate=true;

  /* 裹膜（dressings）：四侧开口盒，挂在 anchor 货物上 */
  dressList=D.dressings||[];
  filmBatch=mkBatch(filmGeometry(), filmMat, Math.max(8, dressList.length), false);
  filmBatch.renderOrder=6;
  dressList.forEach(function(d, i){
    col4.setRGB(d.color[0],d.color[1],d.color[2]);
    filmBatch.setColorAt(i, col4);
  });
  filmBatch.instanceColor.needsUpdate=true;
  window.__SHOW3D_STATS={statics:D.cargoStatic.length,dynamics:D.cargoDynamic.length,dressings:dressList.length,links:Object.keys(D.links).length,extraPlace:PLACE.length};
}

/* ---- 取货物位姿：静态货物固定值，动态货物按采样缓冲插值 ---- */
function cargoState(id, i0, i1, u){
  var c=cargoById[id]; if(!c) return null;
  if(!c.buf){ return {x:c.x,y:c.y,z:c.z,qx:c.qx,qy:c.qy,qz:c.qz,qw:c.qw}; }
  if(i0 < c.from) return null;
  var span=c.to-c.from;
  var a0=Math.min(Math.max(i0-c.from,0), span), a1=Math.min(Math.max(i1-c.from,0), span);
  var o0=a0*7, o1=a1*7, b=c.buf, ps=c.ps;
  var x=c.base[0] + (b[o0] + (b[o1]-b[o0])*u)/ps;
  var y=c.base[1] + (b[o0+1] + (b[o1+1]-b[o0+1])*u)/ps;
  var z=c.base[2] + (b[o0+2] + (b[o1+2]-b[o0+2])*u)/ps;
  var qx=b[o0+3]/32767+(b[o1+3]-b[o0+3])/32767*u;
  var qy=b[o0+4]/32767+(b[o1+4]-b[o0+4])/32767*u;
  var qz=b[o0+5]/32767+(b[o1+5]-b[o0+5])/32767*u;
  var qw=b[o0+6]/32767+(b[o1+6]-b[o0+6])/32767*u;
  var l=Math.hypot(qx,qy,qz,qw)||1;
  return {x:x,y:y,z:z,qx:qx/l,qy:qy/l,qz:qz/l,qw:qw/l};
}

function applyCargo(i0,i1,u){
  for(var k=0;k<D.cargoDynamic.length;k++){
    var it=D.cargoDynamic[k], mesh=it.kind===1?palBatch:boxBatch;
    if(i0 < it.from){ mesh.setMatrixAt(it.slot, ZERO_M4); continue; }
    var span=it.to-it.from;
    var a0=Math.min(Math.max(i0-it.from,0), span), a1=Math.min(Math.max(i1-it.from,0), span);
    var o0=a0*7, o1=a1*7, b=it.buf, ps=it.ps;
    var x=it.base[0] + (b[o0] + (b[o1]-b[o0])*u)/ps;
    var y=it.base[1] + (b[o0+1] + (b[o1+1]-b[o0+1])*u)/ps;
    var z=it.base[2] + (b[o0+2] + (b[o1+2]-b[o0+2])*u)/ps;
    var qx=b[o0+3]/32767+(b[o1+3]-b[o0+3])/32767*u;
    var qy=b[o0+4]/32767+(b[o1+4]-b[o0+4])/32767*u;
    var qz=b[o0+5]/32767+(b[o1+5]-b[o0+5])/32767*u;
    var qw=b[o0+6]/32767+(b[o1+6]-b[o0+6])/32767*u;
    var l=Math.hypot(qx,qy,qz,qw)||1;
    v3.set(x,y,z); q4.set(qx/l,qy/l,qz/l,qw/l); sc3.set(it.sx,it.sy,it.sz);
    m4.compose(v3,q4,sc3);
    mesh.setMatrixAt(it.slot, m4);
  }
  boxBatch.instanceMatrix.needsUpdate=true;
  palBatch.instanceMatrix.needsUpdate=true;
}

function applyFilms(i0,i1,u){
  for(var k=0;k<dressList.length;k++){
    var d=dressList[k];
    if(i0 < d.from){ filmBatch.setMatrixAt(k, ZERO_M4); continue; }
    var st=cargoState(d.anchor, i0,i1,u);
    if(!st){ filmBatch.setMatrixAt(k, ZERO_M4); continue; }
    v3.set(st.x,st.y,st.z); q4.set(st.qx,st.qy,st.qz,st.qw); sc3.set(1,1,1);
    m4b.compose(v3,q4,sc3);
    var cx=(d.min[0]+d.max[0])/2, cy=(d.min[1]+d.max[1])/2, cz=(d.min[2]+d.max[2])/2;
    v3.set(cx,cy,cz); q4.set(0,0,0,1);
    sc3.set(Math.max(0.0001,d.max[0]-d.min[0]), Math.max(0.0001,d.max[1]-d.min[1]), Math.max(0.0001,d.max[2]-d.min[2]));
    m4c.compose(v3,q4,sc3);
    m4.multiplyMatrices(m4b,m4c);
    filmBatch.setMatrixAt(k,m4);
  }
  filmBatch.instanceMatrix.needsUpdate=true;
}

var qRefTmp=new THREE.Quaternion(), qCurTmp=new THREE.Quaternion(), qDelta=new THREE.Quaternion();
function applyLinks(i0,i1,u){
  var ids=Object.keys(D.links);
  for(var di=0;di<ids.length;di++){
    var L=D.links[ids[di]];
    if(!L.buf) continue;
    var names=L.names, nt=names.length, stride=nt*7, ps=L.pscale, b=L.buf;
    for(var j=0;j<nt;j++){
      var nm=names[j], node=L.nodes[nm], rest=L.rest[nm], ref=L.ref[nm];
      if(!node||!rest) continue;
      var o0=i0*stride+j*7, o1=i1*stride+j*7;
      var px=(b[o0]   + (b[o1]   - b[o0]  )*u)/ps;
      var py=(b[o0+1] + (b[o1+1] - b[o0+1])*u)/ps;
      var pz=(b[o0+2] + (b[o1+2] - b[o0+2])*u)/ps;
      node.position.set(
        rest.p.x + (px - ref[0]),
        rest.p.y + (py - ref[1]),
        rest.p.z + (pz - ref[2])
      );
      var qx=b[o0+3]/32767+(b[o1+3]-b[o0+3])/32767*u;
      var qy=b[o0+4]/32767+(b[o1+4]-b[o0+4])/32767*u;
      var qz=b[o0+5]/32767+(b[o1+5]-b[o0+5])/32767*u;
      var qw=b[o0+6]/32767+(b[o1+6]-b[o0+6])/32767*u;
      var l=Math.hypot(qx,qy,qz,qw)||1;
      qRefTmp.set(ref[3],ref[4],ref[5],ref[6]);
      qCurTmp.set(qx/l,qy/l,qz/l,qw/l);
      qDelta.copy(qRefTmp).invert().multiply(qCurTmp);
      node.quaternion.copy(rest.q).multiply(qDelta);
    }
  }
}

function applyBase(i0,i1,u){
  ['pt_216','pt_217'].forEach(function(id){
    var root=dyn.roots[id]; if(!root) return;
    var B=D.base[id];
    var x=B.x[i0]+(B.x[i1]-B.x[i0])*u;
    var z=B.z[i0]+(B.z[i1]-B.z[i0])*u;
    var yaw=B.yaw[i0]+(B.yaw[i1]-B.yaw[i0])*u;
    root.position.set(x, 0, z);
    root.rotation.y=yaw;
  });
}

/* ============ CAMERA KEYFRAMES（9 点 = 8 段） ============ */
var KPOS=[
 [-8,5.2,9.5],[-9.5,4.8,6],[-4,4.6,6.5],[2.5,4.4,5.5],[6,4.6,3],
 [7,4.8,0],[7,5.0,-3.5],[10,6.5,-3],[8,9.0,-2]
];
var KLOOK=[
 [-17,1.2,0.6],[-11,1.2,0],[0.5,1.3,-0.5],[4.2,1.3,-1.5],[4.4,1.35,-2.6],
 [3.8,1.4,-4.9],[3.8,1.2,-8.4],[10,1.4,-9.2],[18,1.2,-11.8]
];
function v3f(a){return new THREE.Vector3(a[0],a[1],a[2])}
function ss(t){return t*t*(3-2*t)}
function sat(q,a,b){return Math.max(0,Math.min(1,(q-a)/(b-a)))}
function lerp(a,b,t){return a+(b-a)*t}
function camAt(p){
  var segs=KPOS.length-1;
  var x=Math.max(0,Math.min(1,p))*segs;
  var i=Math.min(segs-1,Math.floor(x)); var t=ss(x-i);
  return {pos:v3f(KPOS[i]).lerp(v3f(KPOS[i+1]),t), look:v3f(KLOOK[i]).lerp(v3f(KLOOK[i+1]),t)};
}

/* 滚动进度 → 真实仿真时间 */
function timeAt(q){
  if(q<=0) return PHASES[0].t0;
  if(q>=1) return PHASES[7].t1;
  var pq=q*8, ph=Math.min(7,Math.floor(pq)), tt=pq-ph;
  var p=PHASES[ph];
  return p.t0 + (p.t1-p.t0)*tt;
}

/* 应用某时刻的真实状态（设备/货物/裹膜/AGV） */
function applyFrameAt(t){
  if(!sceneReady) return;
  var f=t*FPS;
  var i0=Math.floor(f); if(i0<0)i0=0; if(i0>NS-1)i0=NS-1;
  var i1=Math.min(NS-1,i0+1), u=f-i0;
  applyLinks(i0,i1,u);
  applyBase(i0,i1,u);
  applyCargo(i0,i1,u);
  applyFilms(i0,i1,u);
}

/* ---------- scroll driver ---------- */
var storyEl=$('#story-scroll');
var target=0, smooth=0;
function updateScroll(){
  var r=storyEl.getBoundingClientRect();
  var total=storyEl.offsetHeight-window.innerHeight;
  var passed=Math.min(total,Math.max(0,-r.top));
  target=total>0?passed/total:0;
  var pct=Math.round(target*100);
  $('#prog-fill').style.height=pct+'%';
  $('#prog-label').textContent='SIM '+pct+'%';
  wake();
}
window.addEventListener('scroll',updateScroll,{passive:true});

/* track fills + phase cards */
function syncPhase(q){
  var pq=q*8, ph=Math.min(7,Math.floor(pq)), t=pq-ph;
  for(var i=0;i<8;i++){
    var f=trackFills[i]; if(!f)continue;
    f.style.transform='scaleX('+(i<ph?1:(i===ph?t:0))+')';
  }
  if(ph!==curPhase){curPhase=ph; setPhase(ph)}
}

/* ---------- 渲染门控：仅叙事段可见且状态变化时渲染 ---------- */
var storyVisible=true, needRender=true, sceneReady=false;
if('IntersectionObserver' in window){
  new IntersectionObserver(function(en){
    storyVisible=en[0].isIntersecting;
    if(storyVisible){needRender=true; wake()}
  },{rootMargin:'80px'}).observe(storyEl);
}
function resize(){
  var w=canvas.clientWidth||window.innerWidth, h=canvas.clientHeight||window.innerHeight;
  renderer.setSize(w,h,false); camera.aspect=w/h; camera.updateProjectionMatrix();
  needRender=true; wake();
}
window.addEventListener('resize',resize);

var running=false, last=0;
function wake(){ if(!running){running=true; last=0; requestAnimationFrame(loop)} }
function loop(now){
  if(!last)last=now;
  var dt=Math.min(.05,(now-last)/1000); last=now;
  var prev=smooth;
  smooth+=(target-smooth)*(REDUCED?1:Math.min(1,dt*6));
  var settling=Math.abs(target-smooth)>2e-4;
  if(storyVisible&&(needRender||settling||Math.abs(prev-smooth)>1e-5||!sceneReady)){
    needRender=false;
    var c=camAt(smooth);
    camera.position.copy(c.pos);
    camera.lookAt(c.look);
    applyFrameAt(timeAt(smooth));
    syncPhase(smooth);
    renderer.render(scene,camera);
  }
  if(storyVisible||settling){ requestAnimationFrame(loop) }
  else{ running=false; }
}

/* init */
resize(); updateScroll(); setPhase(0);
if(REDUCED){smooth=0}
Promise.all(Object.keys(GLB_B64).map(function(k){return loadGLB(k).then(function(s){if(s)MODELS[k]=s})})).then(function(){
  buildWorld();
  sceneReady=true; needRender=true;
  window.__SCENE_READY=true;
  wake();
});
