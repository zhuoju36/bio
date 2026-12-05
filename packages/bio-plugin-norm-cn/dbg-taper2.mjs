import { runChecks } from '@building-in-one/bio-struct-analysis'
import { v8Fixture } from './src/test-support.ts'
import { steelBendingStrengthCheck } from './src/strength-checks.ts'
const doc = v8Fixture({ guid:'x', name:'t', members:[{id:1,kind:'frame',materialId:2,points:[[0,0,3],[4,0,3]],taper:{kind:'linear',stations:[{at:0,sectionId:21},{at:1,sectionId:22}]},taperSegments:2}], frameSections:[{id:21,name:'root',shape:'rect',params:{b:0.01,h:0.6}},{id:22,name:'tip',shape:'rect',params:{b:0.01,h:0.3}}], surfaceSections:[], materials:[{id:2,name:'Q355',kind:'steel',E:2.06e11,nu:0.3}] })
const model = { dofs:6, nodes:[{id:1,coords:[0,0,3]},{id:2,coords:[2,0,3]},{id:3,coords:[4,0,3]}], elements:[{id:1,type:'frame3d',nodes:[1,2],props:{sectionId:'sec-21'}},{id:2,type:'frame3d',nodes:[2,3],props:{sectionId:'sec-21'}}], cases:[{name:'恒载',type:'linear-static',spec:{type:'linear-static'},elementLoads:[]}] }
const values = new Float64Array(24); values[4]=-50000; values[10]=50000; values[16]=-120000; values[22]=120000
const ef = { values, offsets:Uint32Array.from([0,12,24]), elementIds:Uint32Array.from([1,2]), bases:['local','local'], types:['frame3d','frame3d'] }
const result = { cases:{ 恒载:{kind:'static',result:{localEndForces:ef}} }, combinations:{}, statuses:{}, problems:{}, provenance:{} }
const out = runChecks([steelBendingStrengthCheck], { document:doc, model, result, memberElements:new Map([[1,[1,2]]]), metric:()=>[] })
console.log(JSON.stringify(out,null,2))
