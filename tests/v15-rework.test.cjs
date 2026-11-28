'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const base=path.resolve(__dirname,'../previews/assets/v15-rework');
const M=require(path.join(base,'v15-model.js')),D=require(path.join(base,'v15-materials.js'));
const baseline=path.resolve(__dirname,'fixtures/v15-creation-baseline');
const original=require(path.join(baseline,'previews/assets/v15-model.js'));
const form={reason:'已逐项核对合成材料',duration:'3',base:'150',balance:'7.50',capabilities:['publishRequest']};
function run(s,id,action,result='success'){const r=M.item(s,id);return M.execute(s,id,action,{...form},result,'test-'+s.serial+'-'+action,r.version,M.target(s,r)?.version);}
function view(width=425){
 const elements=new Map(),events={};
 function element(id){if(!elements.has(id))elements.set(id,{id,value:'',hidden:false,innerHTML:'',textContent:'',scrollTop:0,dataset:{},style:{},append(){},focus(){},setAttribute(){},querySelectorAll(){return [];},addEventListener(name,fn){events[id+':'+name]=fn;}});return elements.get(id);}
 const store=new Map();
 const ctx={V15Model:M,V15Materials:D,sessionStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)},document:{getElementById:element,querySelectorAll:()=>[],querySelector:()=>null,body:{dataset:{}},addEventListener:(k,fn)=>events[k]=fn},window:{addEventListener(){},scrollTo(){}},innerWidth:width,location:{search:''},URLSearchParams,Intl,Date,setTimeout:()=>0,clearTimeout(){}};
 let code=fs.readFileSync(path.join(base,'v15-preview.js'),'utf8');
 code=code.replace(' const page=new URLSearchParams',` globalThis.audit={state:()=>s,setState:v=>s=v,openFor:openRecord,detailFor:(caseId)=>{id=caseId;return detail();},nextAction,formFor:(caseId,action)=>{id=caseId;form={action,reason:'',duration:'',base:'',balance:'',capabilities:[],restrictionId:''};return formView();},beginFor:(caseId,action)=>{id=caseId;begin(action);},navigate,render,screen:()=>screen,form:()=>form}; const page=new URLSearchParams`);
 vm.runInNewContext(code,ctx);
 return {audit:ctx.audit,element,events,store};
}
test('creation snapshot matches the fixed original hashes independently of later V15 updates',()=>{const hashes=JSON.parse(fs.readFileSync(path.join(base,'original-hashes.json')));for(const [name,hash] of Object.entries(hashes))assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(baseline,...name.split(/[\\/]/)))).digest('hex'),hash,name);});
test('copy has independent storage and preserves every original business rule',()=>{assert.notEqual(M.KEY,original.KEY);const a=fs.readFileSync(path.join(base,'v15-model.js'),'utf8').replace(M.KEY,original.KEY),b=fs.readFileSync(path.join(baseline,'previews/assets/v15-model.js'),'utf8');assert.equal(a.replace(/\r\n/g,'\n'),b.replace(/\r\n/g,'\n'));const store=new Map(),storage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)};M.save(M.create(),storage);assert.equal(original.load(storage),null);assert(M.load(storage));});
test('every local dependency exists, and isolated CSS preserves its creation palette', () => {
 const html = fs.readFileSync(path.join(base, '../../v15-rework.html'), 'utf8');
 for (const match of html.matchAll(/(?:src|href)="(assets\/[^"?]+)(?:\?[^"]*)?"/g)) {
  assert(fs.existsSync(path.join(base, '../..', match[1])), match[1]);
 }
 for (const file of ['v09.css', 'mobile-foundations.css', 'v14.css', 'v15.css', 'admin-web.css', 'v15-context.css']) {
  const current = fs.readFileSync(path.join(base, file), 'utf8').replace(/\r\n/g, '\n');
  const original = fs.readFileSync(path.join(baseline, 'previews/assets', file), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(current, original, file);
 }
 assert(!/fetch\(|XMLHttpRequest/.test(fs.readFileSync(path.join(base, 'v15-preview.js'), 'utf8')));
});
test('all eight cases render the matching materials without manufacturing a new rule',()=>{const {audit}=view();for(const r of audit.state().cases){const html=audit.detailFor(r.id);assert(D.get(r),r.id);assert(html.includes(r.id));assert(html.includes('当前任务'));}assert.equal(D.get({...M.create().cases[0],id:'unrelated'}),null);});
test('category navigation filters the queue instead of silently selecting its first case',()=>{const {audit}=view();audit.navigate('C');assert.equal(audit.screen(),'A');assert.equal(audit.state().logs.length,0);});
test('payment task has direct action and unknown amount until allocation is confirmed',()=>{const {audit}=view();let r=M.item(audit.state(),'P-301');assert.equal(audit.nextAction(r),'allocate');let html=audit.detailFor(r.id);assert(html.includes('完成收款分配后'));assert(!html.includes('多收金额</span><strong>¥0.00'));const before=JSON.stringify(audit.state());html=audit.formFor(r.id,'allocate');assert(html.includes('确认后的分配明细'));assert(html.includes('PAY-A → BILL-A'));assert(html.includes('¥10.00'));assert.equal(JSON.stringify(audit.state()),before,'preview must not mutate records');audit.beginFor(r.id,'allocate');assert.equal(audit.form().action,'allocate');});
test('finance progresses from acceptance to review to notice without premature empty result fields',()=>{const {audit}=view();const s=audit.state(),r=M.item(s,'F-201');assert.equal(audit.nextAction(r),'accept');let html=audit.detailFor(r.id);assert(!html.includes('核验结果与补缴'));run(s,r.id,'accept');assert.equal(audit.nextAction(r),'review');run(s,r.id,'review');assert.equal(audit.nextAction(r),'notify');html=audit.detailFor(r.id);assert(html.includes('核验结果与补缴'));run(s,r.id,'notify');assert.equal(r.supplementDue,M.plus(M.NOW,72));});
test('payment and refund close through separate allocation, assessment, request and query steps',()=>{const s=M.create(),r=run(s,'P-301','allocate');assert.equal(r.excess,1000);assert.equal(r.items.find(x=>x.id==='BILL-C').remaining,1500);run(s,r.id,'refundCheck');run(s,r.id,'refund');assert.equal(r.refunded,0);M.refundResult(s,r.id,'unknown');assert(!M.actions(r).includes('refund'));M.refundResult(s,r.id,'success');assert.equal(M.bucket(r),'done');assert.equal(r.refunded,1000);assert.equal(s.logs.length,5);});
test('failure preserves record; unknown blocks repeat execution until query',()=>{for(const result of ['failed','unknown']){const s=M.create(),before=JSON.stringify(M.item(s,'R-101'));run(s,'R-101','rectify',result);assert.equal(JSON.stringify(M.item(s,'R-101')),before);assert.equal(s.logs.length,0);if(result==='unknown'){assert(s.pending);assert.throws(()=>run(s,'R-101','remove'));M.query(s,'success');assert.equal(M.item(s,'R-101').status,'待整改');assert.equal(s.logs.length,1);}}});
test('account controls are secondary; missing evidence and permissions still block operations',()=>{const {audit}=view();assert(audit.detailFor('R-101').includes('<details class="panel account-section">'));const s=M.create(),r=M.item(s,'I-401');r.verified=false;assert(!M.actions(r).includes('faultRecord'));s.role='user';assert.throws(()=>M.item(s,'R-101'));});
test('fault task advances through protection then recovery and reaches completed bucket',()=>{const {audit}=view();const s=audit.state(),r=M.item(s,'I-401');assert.equal(audit.nextAction(r),'faultRecord');run(s,r.id,'faultRecord');assert.equal(audit.nextAction(r),'recover');run(s,r.id,'recover');assert.equal(M.bucket(r),'done');assert.equal(r.affected[0].protection,M.plus(M.NOW,24));assert(audit.detailFor(r.id).includes('恢复后保护截止'));});
test('changing operation does not reuse an unrelated saved reason or amount',()=>{const {audit}=view();audit.state().drafts['R-101']={action:'remove',reason:'下架理由',duration:'30',base:'123'};audit.beginFor('R-101','request');assert.equal(audit.form().reason,'');assert.equal(audit.form().base,'');assert.equal(audit.form().action,'request');});
test('controller renders both narrow and desktop shells',()=>{for(const width of [375,425,768,1280,1440]){const v=view(width);v.audit.render();assert(v.element('content').innerHTML.length>0);assert.equal(v.element('desktop-queue').innerHTML.length>0,width>=1000);}});
test('content moderation offers a decision choice instead of a preselected conclusion',()=>{const v=view();v.audit.openFor('R-101');const footer=v.element('footer').innerHTML;assert(footer.includes('选择处理方式'));assert(!footer.includes('确认无需处置'));assert(!footer.includes('data-operation="conclude"'));assert.equal(v.audit.state().logs.length,0);});
test('finance does not duplicate its primary action in a second operation panel',()=>{const {audit}=view();const html=audit.detailFor('F-201');assert(!html.includes('data-operation="accept"'));assert(html.includes('data-operation="request"'));});
test('long demo queues retain explicit matching material references',()=>{const source=M.create().cases[0],copy={...source,id:'R-LONG-0'};D.registerCopy(copy.id,source.id);assert.equal(D.get(copy).subject.title,D.get(source).subject.title);assert.equal(D.get({...copy,title:'不匹配的标题'}),null);});
