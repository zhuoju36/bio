import { runChecks, CONVENTIONS } from '@building-in-one/bio-struct-analysis'
import { v8Fixture } from './src/test-support.ts'
import { steelBendingStrengthCheck } from './src/strength-checks.ts'
const HW300 = { id: 11, name: 'HW300×300', shape: 'h', params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 } }
const Q355 = { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, nu: 0.3 }
const doc = v8Fixture({ guid: 'x', name:'t', units:'SI', conventions: CONVENTIONS, specializations:[], codes:[], nextId:100, members:[{id:1,kind:'frame',sectionId:11,materialId:2,points:[[0,0,3],[4,0,3]]}], frameSections:[HW300], surfaceSections:[], materials:[Q355], groups:[], supports:[], patterns:[], loadCases:[], loadCombinations:[], analysisConfig:{discretization:{},assumptions:{rigidDiaphragm:false,planeSection:true,slabInplaneStiffness:false}} })
const values = new Float64Array(12); values[4] = -300000
const endForces = { values, offsets: Uint32Array.from([0,12]), elementIds: Uint32Array.from([1]), bases:['local'], types:['frame3d'] }
const result = { cases:{ 恒载: { kind:'static', result:{ localEndForces:endForces } } }, combinations:{}, statuses:{}, problems:{}, provenance:{ solverId:'x', solverVersion:'0', inputHash:'h', elementTypes:['frame3d'], timestamp:'t' } }
const model = { dofs:6, nodes:[{id:1,coords:[0,0,3]},{id:2,coords:[4,0,3]}], elements:[{id:1,type:'frame3d',nodes:[1,2],material:'Q355', props:{sectionId:11}}], cases:[{name:'恒载',type:'linear-static',spec:{type:'linear-static'},elementLoads:[]}] }
const ctx = { document:doc, model, result, memberElements:new Map([[1,[1]]]), metric:()=>[] }
const out = runChecks([steelBendingStrengthCheck], ctx)
console.log(JSON.stringify(out.map(o=>({v:o.verdict,s:o.skipReason,d:o.demand,c:o.capacity})),null,2))
