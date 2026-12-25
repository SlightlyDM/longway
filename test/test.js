// node test.js <dir with data/> ... ; runs the planner and navigator against real road samples
const {LW,load,places}=require('./lib');require('../app/nav.js');
let bad=0;const ok=(c,m)=>{if(!c){bad++;console.log('  FAIL',m)}};
let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647,gauss=()=>Math.sqrt(-2*Math.log(rnd()+1e-9))*Math.cos(6.283*rnd());
const drive=(R,noise,from=0,to=R.meters,nav=new LW.Nav(R))=>{const said=[];let at=from,off=0,n=0,maxErr=0;nav.pos=from;
 while(at<to){const g=R.segs[nav.segAt(at)],L=R.cum[g.b]-R.cum[g.a],v=Math.max(4,Math.min(36,L/Math.max(.1,R.tcum[g.b]-R.tcum[g.a])));at+=v;const p=nav.point(at);
  const la=p.lat+gauss()*noise/110574,lo=p.lon+gauss()*noise/(111320*Math.cos(p.lat*Math.PI/180));const u=nav.update({lat:la,lon:lo,speed:v,heading:(p.h+gauss()*6+360)%360,acc:noise+3,t:n*1000});n++;if(u.offRoute)off++;said.push(...u.say.map(s=>[at,s]));maxErr=Math.max(maxErr,Math.abs(u.pos-at));if(u.done)break;}
 return{nav,said,off,n,maxErr}};
for(const dir of process.argv.slice(2)){
 const {g}=load(dir),pl=places(dir),P=new LW.Planner(g,{});let trips=0,wrong=0,caught=0,rejoined=0,kept=0,keptN=0;
 for(let k=0;k<24;k++){const a=pl[Math.floor(rnd()*pl.length)],b=pl[Math.floor(rnd()*pl.length)];const A=P.snap(a[3],a[2]),B=P.snap(b[3],b[2]);if(!A||!B||LW.hav(A.lat,A.lon,B.lat,B.lon)<2000)continue;
  const ex=[0,10,25,45][k%4]*60,r=P.plan(A,B,ex);if(!r)continue;const R=P.finish(r,A,B);trips++;
  // the path must be connected, legal and within the time asked for
  for(let i=1;i<r.ds.length;i++){ok(g.head(r.ds[i-1])===g.tail(r.ds[i]),'gap in route');ok(P.turn(r.ds[i-1],r.ds[i])<Infinity,'illegal turn')}
  for(const d of r.ds)ok(P.ok(d),'wrong way on a one-way');
  ok(R.seconds<=R.directSeconds+ex*1.03+40,`over budget ${R.seconds-R.directSeconds} vs ${ex}`);ok(LW.hav(R.xy[1],R.xy[0],A.lat,A.lon)<5&&LW.hav(R.xy.at(-1),R.xy.at(-2),B.lat,B.lon)<5,'ends off');
  const D=drive(R,6);ok(D.off===0,`false off-route x${D.off} on ${a[0]}-${b[0]}`);ok(D.nav.done,'never arrived '+a[0]+'-'+b[0]);ok(D.maxErr<90,'position slipped '+D.maxErr.toFixed(0));
  for(const s of R.steps.slice(1,-1)){if(s.soft||s.at<40)continue; // a turn right at the start is spoken by the app's opening line
   const w=LW.speakable(s.text).toLowerCase().slice(0,14);ok(D.said.some(([at,t])=>at<s.at+20&&at>s.at-2200&&t.toLowerCase().includes(w)),`never said "${s.text}" at ${s.at|0}: `+(D.said.some(([at,t])=>t.toLowerCase().includes(w))?'':JSON.stringify(R.steps.filter(q=>Math.abs(q.at-s.at)<400).map(q=>[q.at|0,q.text,!!q.soft]))+JSON.stringify(D.said.filter(q=>Math.abs(q[0]-s.at)<500))))}
  // wrong turns: at a random junction take a road that isn't the route
  for(let t=0;t<3;t++){const i=1+Math.floor(rnd()*(r.ds.length-2)),n=g.head(r.ds[i]);let alt=-1;for(let q=g.off[n];q<g.off[n+1];q++){const z=g.adj[q];if(P.ok(z)&&(z^r.ds[i])!==1&&z>>1!==r.ds[i+1]>>1&&g.len[z>>1]>150)alt=z}
   if(alt<0)continue;wrong++;const at=R.cum[R.segs[i].b],nav=new LW.Nav(R);drive(R,4,Math.max(0,at-200),at-5,nav);
   let c=g.coords(alt>>1);if(alt&1){const o=[];for(let j=c.length-2;j>=0;j-=2)o.push(c[j],c[j+1]);c=o}
   let went=0,hit=null;for(let j=2;j<c.length&&!hit;j+=2){const L=LW.hav(c[j-1],c[j-2],c[j+1],c[j]),h=LW.bearing(c[j-1],c[j-2],c[j+1],c[j]);for(let s=0;s<L&&!hit;s+=13){went+=13;const f=s/L,la=c[j-1]+(c[j+1]-c[j-1])*f+gauss()*4/110574,lo=c[j-2]+(c[j]-c[j-2])*f+gauss()*4/82000;const u=nav.update({lat:la,lon:lo,speed:13,heading:h,acc:6});if(u.offRoute)hit={la,lo,h,went,seg:nav.segAt(nav.pos)}}}
   if(!hit)continue;caught++;const A2=P.snap(hit.la,hit.lo,{heading:hit.h,max:400,any:true});const j=P.rejoin(A2,r.ds,hit.seg,B);if(!j)continue;rejoined++;const R2=P.finish(j,A2,B);ok(LW.hav(R2.xy.at(-1),R2.xy.at(-2),B.lat,B.lon)<5,'rejoin ends elsewhere');
   const rest=r.ds.slice(hit.seg+1).filter(d=>P.f[d>>1]>.4),s2=new Set(j.ds);if(rest.length){kept+=rest.filter(d=>s2.has(d)).length/rest.length;keptN++}ok(hit.went<400,'slow to notice: '+hit.went+' m');}
 }
 console.log(`${dir}: ${trips} trips driven, ${wrong} wrong turns, ${caught} noticed, ${rejoined} rejoined, ${(kept/keptN*100).toFixed(0)}% of the good road ahead kept`);
 for(const [d1,r] of g.turnRules){for(const d2 of r.no)ok(P.turn(d1,d2)===Infinity,'banned turn allowed')}
}
for(const [a,b] of [['FM 1488','F M 14 88'],['TX 105','Highway 1 oh 5'],['US 290','U S 2 90'],['FM 1960','F M 19 60'],['FM 2004','F M 20 oh 4'],['RM 337','R M 3 37'],['I 45','I 45'],['Turn left onto FM 149','Turn left onto F M 1 49']])ok(LW.speakable(a)===b,`${a} -> ${LW.speakable(a)}`);
// live traffic: a made-up reply in TomTom's documented shape
global.self={postMessage(){}};global.LW=LW;const src=require('fs').readFileSync(__dirname+'/../app/worker.js','utf8');new Function('self','importScripts',src)(self,undefined);
{const {g}=load(process.argv[2]),P=new LW.Planner(g,{}),pl=places(process.argv[2]),A=P.snap(pl[1][3],pl[1][2]),B=P.snap(pl[2][3],pl[2][2]),R=P.finish(P.plan(A,B,0),A,B);const pts=[];for(let i=0;i<R.cum.length;i+=2)pts.push({latitude:R.xy[2*i+1]+.00002,longitude:R.xy[2*i]});
 const n=pts.length,j={routes:[{legs:[{points:pts}],sections:[{sectionType:'TRAFFIC',startPointIndex:n>>2,endPointIndex:n>>1,simpleCategory:'JAM',delayInSeconds:300},{sectionType:'TRAFFIC',startPointIndex:(n>>1)+2,endPointIndex:(n>>1)+8,simpleCategory:'ROAD_CLOSURE'}]}]};
 const t=self.LWtest.readTraffic(j,R);const sum=[...t.map.values()].filter(Number.isFinite).reduce((a,b)=>a+b,0);ok(t.delay===300&&t.closed===1&&Math.abs(sum-300)<60,`traffic ${t.delay} ${t.closed} ${sum}`);
 const P2=new LW.Planner(g,{delays:t.map}),r2=P2.plan(A,B,1800);const shut=[...t.map].filter(x=>x[1]===Infinity).map(x=>x[0]);ok(r2&&!r2.ds.some(d=>shut.includes(d>>1)),'drove through a closure');}
console.log(bad?bad+' problems':'all good');process.exit(bad?1:0);
