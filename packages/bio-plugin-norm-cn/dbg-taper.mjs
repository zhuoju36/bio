import { v8Fixture } from './src/test-support.ts'
const doc = v8Fixture({ guid:'x', name:'t', members:[{id:1,kind:'frame',materialId:2,points:[[0,0,3],[4,0,3]],taper:{kind:'linear',stations:[{at:0,sectionId:21},{at:1,sectionId:22}]},taperSegments:2}], frameSections:[{id:21,name:'root',shape:'rect',params:{b:0.01,h:0.6}},{id:22,name:'tip',shape:'rect',params:{b:0.01,h:0.3}}], surfaceSections:[], materials:[{id:2,name:'Q355',kind:'steel',E:2.06e11,nu:0.3}] })
console.log(JSON.stringify({m:doc.members, f:doc.frameSections, mat:doc.materials}, null, 2))
