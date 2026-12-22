import {createServer} from 'vite';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
const base=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const repo=path.dirname(base);
const token=randomBytes(24).toString('hex');
const vite=await createServer({root:repo,configFile:false,cacheDir:path.join(base,'.vite'),optimizeDeps:{noDiscovery:true,include:['three','three/webgpu','three/tsl','three/addons/exporters/GLTFExporter.js','three/addons/loaders/GLTFLoader.js'],entries:['digital-twin-migration/tools/export.html']},publicDir:path.join(repo,'public'),resolve:{dedupe:['three']},server:{host:'127.0.0.1',port:5180,strictPort:true,hmr:false,watch:null},plugins:[{name:'migration-output',configureServer(server){server.middlewares.use(async(req,res,next)=>{
 if(!req.url?.startsWith('/__migration/'))return next();
 try{
 const url=new URL(req.url,'http://127.0.0.1:5180');
 if(req.method!=='POST'||req.headers['x-migration-token']!==token){res.statusCode=403;return res.end('Forbidden');}
 const relative=url.searchParams.get('file')||'';
 if(!/^(models|data|evidence)\/[a-zA-Z0-9_./-]+\.(glb|json|png)$/.test(relative)||relative.includes('..'))throw Error('Invalid output');
 const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>512*1024*1024)throw Error('Output too large');chunks.push(chunk);}
 const dest=path.join(base,relative);await mkdir(path.dirname(dest),{recursive:true});await writeFile(dest,Buffer.concat(chunks));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({file:relative,bytes:size}));
 }catch(e){res.statusCode=500;res.end(String(e));}
 });}}]});
const {shippedParts}=await vite.ssrLoadModule('/src/sim/shippedParts.node.ts');
const details=JSON.parse(await readFile(path.join(base,'source/details.json'),'utf8'));
const map=new Map(shippedParts(repo).map(p=>[p.id,p]));
for(const p of details.packages)map.set(p.id,p);
await writeFile(path.join(base,'source/catalog.json'),JSON.stringify([...map.values()],null,2));
await writeFile(path.join(base,'tools/session.json'),JSON.stringify({token}));
await vite.listen();
console.log('Migration builder: http://127.0.0.1:5180/digital-twin-migration/tools/export.html');
