const {LW,load,places}=require('./lib');
const dir=process.argv[2]; const {g}=load(dir); console.log('graph',g.N,'nodes',g.M,'segs',g.turnRules.size,'rules');
const pl=places(dir); const P=new LW.Planner(g,{});
const find=n=>pl.find(p=>p[0].startsWith(n));
const [a,b]=[process.argv[3],process.argv[4]].map(n=>{const p=find(n); if(!p) throw 'no '+n; return P.snap(p[3],p[2])});
const mi=m=>(m/1609).toFixed(1);
for(const ex of [0,10,20,30,45,60]){const t=Date.now();P.runs=0;const r=P.plan(a,b,ex*60);if(!r){console.log('none');continue}
 const R=P.finish(r,a,b);
 console.log(`+${ex}m: ${(R.seconds/60).toFixed(0)} min ${mi(R.meters)} mi, fun ${mi(R.funMeters)} mi, J ${r.m.J.toFixed(0)} rep ${r.m.rep.toFixed(0)}s, ${r.chains.length} stretches, ${P.runs} searches ${Date.now()-t}ms | ${R.best.map(x=>x.name+' '+mi(x.m)).join(', ')}`);
 if(process.argv[5]==ex) for(const s of R.steps) console.log('   ',mi(s.at),s.type,'|',s.text);
 if(process.argv[5]==ex) console.log('bends',R.bends.length,R.bends.slice(0,5));
}
for(const L of [60,120]){const t=Date.now();const r=P.plan(a,null,L*60);if(!r){console.log('no loop');continue}const R=P.finish(r,a,a);console.log(`loop ${L}: ${(R.seconds/60).toFixed(0)} min ${mi(R.meters)} mi fun ${mi(R.funMeters)} rep ${r.m.rep.toFixed(0)}s ${Date.now()-t}ms | ${R.best.map(x=>x.name+' '+mi(x.m)).join(', ')}`)}
