import * as THREE from 'three';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {createPartVisual} from '../../src/render/parts/registry';
import {createSdkPart} from '../../src/core/scene/scene';
import {registerPackage,getPackage} from '../../src/core/parts/partRegistry';
import {resolveScene,renderResolvedKey} from '../../src/core/scene/sceneResolve';
import {effectivelyHiddenSet} from '../../src/core/scene/hierarchy';
import {unitPieces} from '../../src/core/frame';
import {customMeshesSettled} from '../../src/render/parts/sdkPart';
import {modelsSettled,assetsBusy} from '../../src/render/gltf';

const base='/digital-twin-migration/';
const [source,packages,baseline,details,session,poses]=await Promise.all(['source/scene.json','source/catalog.json','source/baseline.json','source/details.json','tools/session.json','source/poses.json'].map(p=>fetch(base+p).then(r=>r.json())));
packages.forEach(p=>registerPackage(p));
const contexts=resolveScene(source.parts,'render');
const hidden=effectivelyHiddenSet(source.parts);
const exporter=new GLTFExporter();
const status=document.querySelector('#status')!;
const output:any={version:1,units:'metre',upAxis:'Y',sourceObjects:source.parts.length,createdAt:new Date().toISOString(),models:[],instances:[],failures:[],differences:[],camera:{...baseline.camera,target:details.target},sourceRunning:details.running};
const materialCache=new Map();
const geometryCache=new Map();
const built=new Map();
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function save(file:string,body:any){const r=await fetch('/__migration/write?file='+encodeURIComponent(file),{method:'POST',headers:{'x-migration-token':session.token},body:body instanceof ArrayBuffer?body:JSON.stringify(body,null,2)});if(!r.ok)throw Error(await r.text());return r.json();}
function stable(v:any):string{if(Array.isArray(v))return '['+v.map(stable).join(',')+']';if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}';return JSON.stringify(v);}
async function hash(v:any){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(stable(v))))].map(x=>x.toString(16).padStart(2,'0')).join('');}
function note(kind:string,name:string){const key=kind+':'+name;if(!output.differences.some(d=>d.key===key))output.differences.push({key,kind,name});}
function material(m:any):THREE.Material{
 if(materialCache.has(m))return materialCache.get(m);
 let n:any;
 if(m.isMeshStandardMaterial||m.isMeshBasicMaterial||m.isMeshPhongMaterial||m.isMeshLambertMaterial){n=m.clone();if(m.onBeforeCompile!==THREE.Material.prototype.onBeforeCompile)note('Custom shader effect reduced to standard material',m.name||m.type);}
 else {const u=m.uniforms||{};n=new THREE.MeshStandardMaterial({color:m.color||u.color?.value||u.uColor?.value||0x808080,roughness:m.roughness??0.7,metalness:m.metalness??0});note('Unsupported shader converted to approximate PBR',m.name||m.type);}
 n.userData={};n.name=m.name||m.type;n.side=m.side;n.transparent=m.transparent;n.opacity=m.opacity;n.alphaTest=m.alphaTest;
 if(n.isMeshStandardMaterial){n.envMap=null;n.envMapIntensity=1;}
 materialCache.set(m,n);return n;
}
function cleanGeometry(g:any){if(geometryCache.has(g))return geometryCache.get(g);const out=g.clone();for(const key of Object.keys(out.attributes))if(!['position','normal','uv','uv1','uv2','color','tangent','skinIndex','skinWeight'].includes(key))out.deleteAttribute(key);out.userData={};geometryCache.set(g,out);return out;}
function copyTree(o:any):THREE.Object3D|null{
 if(!o.visible||o.userData?.authorHidden)return null;
 let n:any;
 if(o.isMesh){
  const mats=Array.isArray(o.material)?o.material.map(material):material(o.material);
  if(o.isInstancedMesh){
   n=new THREE.InstancedMesh(cleanGeometry(o.geometry),mats,o.count);n.instanceMatrix.copy(o.instanceMatrix);
   if(o.instanceColor){n.instanceColor=o.instanceColor.clone();note('Instance colors require verification',o.name||o.geometry.type);}
  }else n=new THREE.Mesh(cleanGeometry(o.geometry),mats);
 }else if(o.isLine||o.isPoints||o.isSprite){note('Non-mesh overlay excluded from GLB',o.name||o.type);return null;}
 else n=new THREE.Group();
 n.name=o.userData?.linkName||o.name||'';n.position.copy(o.position);n.quaternion.copy(o.quaternion);n.scale.copy(o.scale);n.updateMatrix();
 n.userData={};if(o.userData?.linkName)n.userData.linkName=o.userData.linkName;
 for(const child of o.children){const c=copyTree(child);if(c)n.add(c);}
 return n;
}
async function settle(objects:any[]){
 for(let i=0;i<2;i++){await Promise.all([customMeshesSettled(),modelsSettled()]);await sleep(0);}
 const start=performance.now();
 while(assetsBusy()){if(performance.now()-start>60000)throw Error('Asset load timeout');await sleep(50);}
 const missing=[];
 for(const root of objects)root.traverse(o=>{if(!o.isMesh)return;for(const m of Array.isArray(o.material)?o.material:[o.material])for(const [k,t]of Object.entries(m))if((t as any)?.isTexture&&!['envMap'].includes(k)&&!(t as any).image)missing.push(m.name+':'+k);});
 if(missing.length)throw Error('Missing texture image: '+[...new Set(missing)].join(','));
}
async function build(part:any,parts:any[],ctx?:any){
 const visual=createPartVisual(part);visual.update(part,ctx);
 const root=new THREE.Group();root.add(visual.object);
 const pieces=unitPieces(parts,part);for(const p of pieces){const v=createPartVisual(p);v.update(p);root.add(v.object);}
 await settle([root]);
 // Static source capture includes controller-computed idle articulation not saved in params.pose.
 const captured=poses.poses[part.id];
 if(captured&&!poses.running)visual.object.traverse(n=>{const p=captured.links[n.userData.linkName];if(p){n.position.fromArray(p.position);n.quaternion.fromArray(p.quaternion);n.scale.fromArray(p.scale);n.updateMatrix();}});
 root.updateMatrixWorld(true);
 const clean=copyTree(root)!;clean.name=part.id;clean.userData={partId:part.id,packageId:part.packageId||null,sourceParent:part.parent||null};
 return {root:clean,pieces:pieces.map(p=>p.id),part};
}
function stats(root:any){let meshes=0,triangles=0;root.traverse(o=>{if(o.isMesh){meshes++;triangles+=(o.geometry.index?.count||o.geometry.attributes.position.count)/3*(o.isInstancedMesh?o.count:1);}});root.updateMatrixWorld(true);const box=new THREE.Box3().setFromObject(root);return {meshes,triangles:Math.round(triangles),bounds:box.isEmpty()?null:{min:box.min.toArray(),max:box.max.toArray()}};}
async function encode(root:any,file:string){const s=stats(root);if(!s.meshes)return {...s,status:'no-geometry',file:null};const bytes=await exporter.parseAsync(root,{binary:true,onlyVisible:true,maxTextureSize:4096});if(!(bytes instanceof ArrayBuffer))throw Error('Exporter did not produce GLB');await save(file,bytes);return {...s,status:'exported',file,bytes:bytes.byteLength};}
async function exportOne(part:any,kind:string,parts:any[],ctx?:any){
 const pkg=part.packageId?getPackage(part.packageId):null;
 const key=(await hash({type:part.type,package:pkg,params:part.params,context:renderResolvedKey(part.id,ctx),capturedPose:poses.poses[part.id],pieces:unitPieces(parts,part).map(p=>({packageId:p.packageId,params:p.params})),building:part.type==='building'?part:null})).slice(0,20);
 const old=output.models.find(m=>m.key===key);
 if(old){return old;}
 const obj=await build(part,parts,ctx);
 // Source scene groups use world-space soft parenting. Inverse the device transform once.
 const transform=new THREE.Matrix4();const q=new THREE.Quaternion().setFromEuler(new THREE.Euler(part.rotationX||0,part.rotationY||0,part.rotationZ||0,'YXZ'));
 transform.compose(new THREE.Vector3(...part.position),q,new THREE.Vector3(1,1,1));
 obj.root.applyMatrix4(transform.clone().invert());obj.root.updateMatrixWorld(true);
 const id=(part.packageId||part.type).replace(/[^a-zA-Z0-9_-]/g,'-');
 const file='models/'+kind+'/'+id+'-'+key+'.glb';
 const result={key,label:part.name||pkg?.name||part.packageId||part.type,packageId:part.packageId||null,kind,sourceId:part.id,params:part.params,joints:pkg?.geometry?.joints||[],links:pkg?.geometry?.links?.map(l=>({name:l.name,parent:l.parent,offset:l.offset,rotation:l.rotation,quat:l.quat}))||[],generatedPieces:obj.pieces,...await encode(obj.root,file)};
 output.models.push(result);built.set(part.id,obj);return result;
}
async function samples(){const selected=['dt.six-axis-robot','dt.roller-conveyor','dt.unit-load'];const parts=selected.map(id=>source.parts.find(p=>p.packageId===id)||createSdkPart(getPackage(id)!,'sample-'+id,[0,0,0],0));parts.push(source.parts.find(p=>p.type==='building'));const results=[];for(const p of parts.filter(Boolean)){status.textContent='小样 '+p.id;try{results.push(await exportOne(p,'samples',source.parts,contexts.get(p.id)));}catch(e){output.failures.push({stage:'sample',id:p.id,error:String(e)});}}await save('data/samples.json',{models:results,failures:output.failures,differences:output.differences});return results.map(r=>({id:r.sourceId,file:r.file,meshes:r.meshes,bytes:r.bytes}));}
async function run(){
 output.models=[];output.failures=[];built.clear();
 for(const pkg of packages){const p=createSdkPart(pkg,'catalog-'+pkg.id,[0,0,0],0);status.textContent='默认型号 '+pkg.id;try{await exportOne(p,'catalog',[p]);}catch(e){output.failures.push({stage:'catalog',id:pkg.id,error:String(e)});}}
 const factory=new THREE.Group();factory.name='Palletizing factory';
 for(const p of source.parts){status.textContent='场景 '+p.id+' / '+source.parts.length;
  try{
   const model=await exportOne(p,'variants',source.parts,contexts.get(p.id));
   const instance={id:p.id,name:p.name,type:p.type,parent:p.parent||null,packageId:p.packageId||null,position:p.position,rotation:[p.rotationX||0,p.rotationY||0,p.rotationZ||0],rotationOrder:'YXZ',modelKey:model.key,hidden:hidden.has(p.id),params:p.params};output.instances.push(instance);
   if(!hidden.has(p.id)){
    // Fresh reconstruction avoids serializable clone userData and restores the exact authored world pose.
    const object=await build(p,source.parts,contexts.get(p.id));factory.add(object.root);
   }
  }catch(e){output.failures.push({stage:'instance',id:p.id,error:String(e)});}
 }
 await save('data/manifest.partial.json',output);
 output.factory=await encode(factory,'models/factory.glb');
 output.factory.sourceObjects=source.parts.length;
 await save('data/manifest.json',output);status.textContent=JSON.stringify({models:output.models.length,instances:output.instances.length,failures:output.failures,factory:output.factory},null,2);(window as any).migration.factory=factory;
 return {models:output.models.length,instances:output.instances.length,failures:output.failures,factory:output.factory};
}
async function previewSamples(){
 const sampleData=await fetch(base+'data/samples.json').then(r=>r.json());
 const grid=document.createElement('div');grid.style.cssText='display:grid;grid-template-columns:repeat(2,600px);gap:12px';document.body.appendChild(grid);
 const checks=[];
 for(const m of sampleData.models){
  const p=source.parts.find(p=>p.id===m.sourceId);const orig=await build(p,source.parts,contexts.get(p.id));
  const tf=new THREE.Matrix4().compose(new THREE.Vector3(...p.position),new THREE.Quaternion().setFromEuler(new THREE.Euler(p.rotationX||0,p.rotationY||0,p.rotationZ||0,'YXZ')),new THREE.Vector3(1,1,1));orig.root.applyMatrix4(tf.invert());
  const gltf=await new GLTFLoader().loadAsync(base+m.file);
  checks.push({id:p.id,source:stats(orig.root),exported:stats(gltf.scene)});
  const bounds=new THREE.Box3().setFromObject(orig.root);const center=bounds.getCenter(new THREE.Vector3());const radius=bounds.getSize(new THREE.Vector3()).length()/2;
  for(const [label,obj] of [['原构建器',orig.root],['GLB回读',gltf.scene]] as any){
   const cell=document.createElement('div');cell.textContent=m.label+' — '+label;grid.appendChild(cell);
   const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(600,380);renderer.toneMapping=THREE.AgXToneMapping;cell.appendChild(renderer.domElement);
   const scene=new THREE.Scene();scene.background=new THREE.Color('#9fb1c4');scene.add(obj,new THREE.HemisphereLight(0xffffff,0x777777,2.5));const light=new THREE.DirectionalLight(0xffffff,3);light.position.set(6,10,8);scene.add(light);
   const camera=new THREE.PerspectiveCamera(45,600/380,.01,2000);camera.position.copy(center).add(new THREE.Vector3(1,.65,1).normalize().multiplyScalar(radius*2.7));camera.lookAt(center);renderer.render(scene,camera);
  }
 }
 await save('evidence/sample-roundtrip.json',checks);return checks;
}
(window as any).migration={samples,run,output,source,packages,build,stats,save,previewSamples};status.textContent='就绪：'+source.parts.length+'个场景对象，'+packages.length+'个部件包';
