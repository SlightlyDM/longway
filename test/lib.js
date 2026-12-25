const fs=require('fs'),zlib=require('zlib'),path=require('path');
require('../app/router.js'); const LW=globalThis.LW;
exports.LW=LW;
exports.load=function(dir){const m=JSON.parse(fs.readFileSync(dir+'/data/manifest.json'));const bl=[];
 for(const k of ['g1','g2'])for(const xy in m[k]){bl.push({key:k+'/'+xy,b:LW.decodeBlock(new Uint8Array(zlib.gunzipSync(fs.readFileSync(`${dir}/data/${k}/${xy}.bin`))))})}
 return {m,blocks:bl,g:new LW.Graph(bl)}};
exports.places=dir=>JSON.parse(fs.readFileSync(dir+'/data/places.json'));
