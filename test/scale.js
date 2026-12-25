const {LW,load}=require('./lib');const fs=require('fs'),zlib=require('zlib');
const dir='/tmp/data_big',m=JSON.parse(fs.readFileSync(dir+'/data/manifest.json'));
const T2B=(z,x,y)=>{const n=2**z;const lat=v=>Math.atan(Math.sinh(Math.PI*(1-2*v/n)))*180/Math.PI;return [x/n*360-180,lat(y+1),(x+1)/n*360-180,lat(y)]};
const dist=(b,p)=>{const x=Math.max(b[0],Math.min(b[2],p[1])),y=Math.max(b[1],Math.min(b[3],p[0]));return LW.hav(y,x,p[0],p[1])};
const A=[29.68,-98.45],B=[31.0,-96.6];console.log('crow flies',(LW.hav(...A,...B)/1609).toFixed(0),'mi');
function blocks(D){const o=[];for(const k in m.g1){const [x,y]=k.split('/').map(Number),b=T2B(10,x,y);if(dist(b,A)+dist(b,B)<=D)o.push('g1/'+k)}
 for(const k in m.g2){const [x,y]=k.split('/').map(Number),b=T2B(11,x,y);if(Math.min(dist(b,A),dist(b,B))<3000)o.push('g2/'+k)}return o}
const L=LW.hav(...A,...B);
for(const [ex,D] of [[0,L*1.2+1e4],[60,L*1.45+1e4],[120,L*1.7+1e4]]){
 let t=Date.now();const ks=blocks(D);const bl=ks.map(k=>({key:k,b:LW.decodeBlock(new Uint8Array(zlib.gunzipSync(fs.readFileSync(`${dir}/data/${k}.bin`))))}));const t1=Date.now()-t;t=Date.now();
 const g=new LW.Graph(bl);const t2=Date.now()-t;t=Date.now();const P=new LW.Planner(g,{when:new Date(2026,11,28,17)});const t3=Date.now()-t;t=Date.now();
 const a=P.snap(...A),b=P.snap(...B);const t4=Date.now()-t;t=Date.now();const r=P.plan(a,b,ex*60);const t5=Date.now()-t;t=Date.now();const R=P.finish(r,a,b);
 console.log(`+${ex}: ${ks.length} blocks, ${g.M} segs; decode ${t1} graph ${t2} score ${t3} snap ${t4} plan ${t5} (${P.runs} searches) finish ${Date.now()-t} ms -> ${(R.seconds/3600).toFixed(2)} h (direct ${(R.directSeconds/3600).toFixed(2)}) ${(R.meters/1609).toFixed(0)} mi fun ${(R.funMeters/1609).toFixed(0)} rep ${r.m.rep.toFixed(0)} stretches ${r.chains.length} steps ${R.steps.length}`);
}
