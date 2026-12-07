const assert = require('assert/strict');
const {loadBackgroundForTest}=require('./background.test');
const loginUrl='https://login.yahoo.co.jp/config/login?src=auc';
const timeoutUrl='https://login.yahoo.co.jp/config/login?auth_lv=1&.src=auc&.done=https%3A%2F%2Fbuy.auctions.yahoo.co.jp%2F';
const recoveredUrl='https://login.yahoo.co.jp/config/login?.src=auc&.done=https://contact.auctions.yahoo.co.jp/trade/top';
function fixture({start='provider',error=false,holdProvider=false,nativePin=false,pinError=false,
 pinAppearsOnAnswer=false,pinDisappearsOnAnswer=false,timeoutOnAnswer=false,timeoutRecovery='provider'}={}){
 let phase=start;let now=100000;let emailFills=0;const calls=[];const nativeClicks=[];const titles=[];const storage={};let challenge;let answerReceived=false;
 let recovered=false;let timeoutProbesAfterReload=0;let pinChallenges=0;
 class Clock extends Date{static now(){return now;}}
 const tab=()=>({id:7,windowId:9,status:'complete',active:true,url:phase==='done'?'https://auctions.yahoo.co.jp/':
   recovered?recoveredUrl:start==='timeout'?timeoutUrl:nativePin && !pinAppearsOnAnswer?'https://login.yahoo.co.jp/config/login?cpt=test':loginUrl});
 const api=loadBackgroundForTest({disableAutoStart:true,Date:Clock,
  setTimeout(fn,ms){if(!/reject\(|finish\(reject/.test(String(fn))){now+=ms;queueMicrotask(fn);}return 1;},
  localStorage:{async get(){return {yahooBinding:{accountId:2,token:'bound-test'}};},async set(){}},
  sessionStorage:{async get(){return storage;},async set(data){Object.assign(storage,structuredClone(data));},async remove(key){delete storage[key];}},
  windows:{async update(){return {id:9};}},
  tabs:{async get(){return tab();},async query(){return [tab()];},async update(){return tab();},
   async reload(tabId){
    assert.equal(tabId,7);calls.push('reload');
    if(phase==='timeout'){recovered=true;phase=timeoutRecovery;}
    else if(phase!=='email')phase='provider';
   },
   async create(props){assert.ok(props.url.startsWith('https://mail.google.com/'));return {id:90};},async remove(){}},
  scripting:{async executeScript(payload){
   const source=String(payload.func);
   if(source.includes('document.title=title')||source.includes('document.title = title'))titles.push(payload.args[0]);
   if(source.includes('loginAction')){
    if(phase==='methods')return [{result:{stage:'methods',alreadyClicked:true}}];
    return [{result:null}];
   }
   if(source.includes('const codeInput'))return [{result:['email','email-with-timeout'].includes(phase)?{email:true,maskedAddress:'do*******@g********',submitted:false}:null}];
   if(source.includes('input.getClientRects()'))return [{result:phase==='pin' && (!nativePin || pinAppearsOnAnswer)}];
   if(source.includes('settings.baseline'))return [{result:payload.args[0].baseline?{ready:true,rows:[]}:{messages:[{messageId:'fresh-code',sender:'login-master@mail.yahoo.co.jp',recipient:'donald@gmail.com',date:new Date(now).toISOString(),text:'確認コード：012345'}]}}];
   if(source.includes('emailCode')){assert.equal(payload.args[0],'012345');emailFills++;phase='provider';return [{result:{success:true,submittedAt:now}}];}
   return [{result:null}];
  }},
  fetch:async(url,request={})=>{
   const path=new URL(url).pathname;const body=request.body?JSON.parse(request.body):{};calls.push(path);
   const json=value=>({ok:true,async json(){return value;}});
   if(path.endsWith('/foreground/acquire'))return json({success:true,token:'owned-lock'});
   if(path.endsWith('/manual-passkey/pin-probe'))return json({success:true,pinDetected:false});
   if(path.endsWith('/manual-passkey/select')){
    assert.equal(body.foreground_token,'owned-lock');assert.ok(body.windowTitle.startsWith('GDAIPAI-2-'));assert.ok(body.windowTitle.endsWith('-PASSKEY'));
    if(error)return json({success:false,error:'ambiguous provider'});
    if(phase==='timeout' || phase==='email-with-timeout' || (recovered && ++timeoutProbesAfterReload === 1)){
     return json({success:true,detected:false,timedOut:true});
    }
    if(['provider','methods'].includes(phase)){
     if(body.previousDialogId==='provider-1')return json({success:true,detected:true,clicked:false,alreadyClicked:true,dialogId:'provider-1'});
     nativeClicks.push(body);if(!holdProvider)phase='pin';return json({success:true,detected:true,clicked:true,dialogId:'provider-'+nativeClicks.length});
    }
    return json({success:true,detected:false,pinDetected:nativePin && phase==='pin' &&
      (!pinAppearsOnAnswer || answerReceived) && (!pinDisappearsOnAnswer || !answerReceived)});
   }
   if(path.endsWith('/challenge')){
    challenge=body;
    if (body.type === 'pin') pinChallenges++;
   }
   if(path.endsWith('/email/claim'))return json({success:true,claimed:true});
   if(path.endsWith('/current'))return json(challenge?{found:true,...challenge}:{found:false});
   if(path.includes('/manual-captcha/answer/') && challenge?.type==='pin'){
    if (timeoutOnAnswer && !answerReceived) phase='timeout';
    answerReceived=true;
   }
   if(path.endsWith('/manual-pin/type')){
    assert.equal(phase,'pin');assert.equal(body.pin,'123456');
    assert.equal(body.nativePin,undefined,'all PIN entry uses the original server keyboard request');
    assert.equal(body.foreground_token,'owned-lock');
    assert.ok(body.windowTitle.endsWith('-PIN'));
    if(pinError)return json({success:false,error:'native PIN focus failed'});
    phase='done';return json({success:true,digits:6});
   }
   return json({success:true,answered:true,answer:'123456'});
  }
 });
 return {api,tab,calls,nativeClicks,titles,storage,phase:()=>phase,emailFills:()=>emailFills,challenge:()=>challenge,pinChallenges:()=>pinChallenges};
}
(async()=>{
 const f=fixture();const first=await f.api.selectManualGooglePasskey(f.tab());assert.equal(first.clicked,true);
 assert.equal(f.storage.manualPasskeyProviderSession.dialogId,'provider-1');
 assert.equal((await f.api.selectManualGooglePasskey(f.tab(),{force:true})).detected,false);
 assert.equal(f.storage.manualPasskeyProviderSession,undefined);
 assert.equal(f.nativeClicks.length,1);
 assert.ok(f.titles[0].endsWith('-PASSKEY'));
 const flow=fixture();const result=await flow.api.handleManualVerificationIfPresent(flow.tab());
 assert.equal(result.tab.url,'https://auctions.yahoo.co.jp/');
 assert.equal(flow.nativeClicks.length,2,'Initial chooser and a new chooser reopened by original PIN refresh are each handled');
 const selectedAt=flow.calls.indexOf('/api/plugin/manual-passkey/select');const typedAt=flow.calls.indexOf('/api/plugin/manual-pin/type');assert.ok(selectedAt<typedAt);
 assert.equal(flow.calls.filter(p=>p==='/api/plugin/manual-pin/type').length,1);
 assert.equal(flow.calls.filter(p=>p==='reload').length,1,'ordinary PIN keeps its original refresh');
 for(const options of [{start:'provider'},{start:'pin'},{start:'pin',pinAppearsOnAnswer:true}]){
  const native=fixture({...options,nativePin:true});
  const result=await native.api.handleManualVerificationIfPresent(native.tab());
  assert.equal(result.tab.url,'https://auctions.yahoo.co.jp/');
  assert.equal(native.nativeClicks.length,options.start==='provider'?1:0);
  assert.equal(native.calls.includes('reload'),false);
  assert.equal(native.calls.filter(p=>p==='/api/plugin/manual-pin/type').length,1);
 }
 const noFocus=fixture({start:'pin',nativePin:true,pinError:true});
 await assert.rejects(noFocus.api.handleManualVerificationIfPresent(noFocus.tab()),/native PIN focus failed/);
 assert.equal(noFocus.calls.includes('reload'),false);
 assert.equal(noFocus.calls.filter(p=>p==='/api/plugin/manual-pin/type').length,1);
 assert.equal(noFocus.challenge().phase,'error');
 const disappeared=fixture({start:'pin',nativePin:true,pinDisappearsOnAnswer:true});
 await assert.rejects(disappeared.api.handleManualVerificationIfPresent(disappeared.tab()),/原生 PIN 弹窗已消失/);
 assert.equal(disappeared.calls.includes('reload'),false);
 assert.equal(disappeared.calls.includes('/api/plugin/manual-pin/type'),false);
 for (const options of [
  {start:'timeout'},
  {start:'timeout',timeoutRecovery:'pin'},
  {start:'pin',timeoutOnAnswer:true},
  {start:'pin',timeoutOnAnswer:true,timeoutRecovery:'pin'}
 ]) {
  const recovered=fixture({...options,nativePin:true});
  const result=await recovered.api.handleManualVerificationIfPresent(recovered.tab());
  assert.equal(result.tab.url,'https://auctions.yahoo.co.jp/');
  assert.equal(recovered.calls.filter(call=>call==='reload').length,1);
  assert.equal(recovered.nativeClicks.length,options.timeoutRecovery==='pin'?0:1);
  assert.equal(recovered.pinChallenges(),1,'Reuse the administrator PIN when recovery happens after submission');
  assert.equal(recovered.calls.filter(call=>call.endsWith('/manual-pin/type')).length,1);
  assert.ok(recovered.calls.indexOf('reload') < recovered.calls.indexOf('/api/plugin/manual-pin/type'));
 }
 const answeredBeforeResume=fixture({start:'timeout',nativePin:true});
 const resumed=await answeredBeforeResume.api.handleManualVerificationIfPresent(answeredBeforeResume.tab(),{pinAnswer:'123456'});
 assert.equal(resumed.tab.url,'https://auctions.yahoo.co.jp/');
 assert.equal(answeredBeforeResume.pinChallenges(),0,'An existing admin answer survives timeout recovery');
 assert.equal(answeredBeforeResume.calls.filter(call=>call==='reload').length,1);
 assert.equal(answeredBeforeResume.calls.filter(call=>call.endsWith('/manual-pin/type')).length,1);
 const unrecoverable=fixture({start:'pin',nativePin:true,timeoutOnAnswer:true,timeoutRecovery:'timeout'});
 await assert.rejects(unrecoverable.api.handleManualVerificationIfPresent(unrecoverable.tab()),/刷新后仍未恢复/);
 await assert.rejects(unrecoverable.api.selectManualGooglePasskey(unrecoverable.tab()),/刷新后仍未恢复/);
 assert.equal(unrecoverable.calls.filter(call=>call==='reload').length,1);
 assert.equal(unrecoverable.calls.includes('/api/plugin/manual-pin/type'),false);
 assert.equal(unrecoverable.challenge().phase,'error');
 const alreadyEmail=fixture({start:'email-with-timeout'});
 await alreadyEmail.api.selectManualGooglePasskey(alreadyEmail.tab());
 assert.equal(alreadyEmail.calls.includes('reload'),false,'Do not refresh a visible email code form');
 const returnedToEmail=fixture({start:'timeout',timeoutRecovery:'email'});
 const emailHandoff=await returnedToEmail.api.selectManualGooglePasskey(returnedToEmail.tab());
 assert.equal(emailHandoff.tabAfterTimeout.url,recoveredUrl);
 assert.equal(returnedToEmail.calls.filter(call=>call==='reload').length,1);
 assert.equal(returnedToEmail.emailFills(),0);
 const purchase=fixture({start:'timeout'});
 const purchaseProbe=await purchase.api.selectManualGooglePasskey(purchase.tab(),{probeOnly:true});
 assert.equal(purchaseProbe.pinDetected,false);
 assert.equal(purchase.calls.includes('reload'),false);
 assert.equal(purchase.calls.includes('/api/plugin/manual-passkey/select'),false);
 const held=fixture({holdProvider:true});await held.api.selectManualGooglePasskey(held.tab());
 assert.equal((await held.api.selectManualGooglePasskey(held.tab(),{force:true})).alreadyClicked,true);assert.equal(held.nativeClicks.length,1,'Do not click the same native dialog twice');
 const afterEmail=fixture({start:'email'});const emailResult=await afterEmail.api.handleManualVerificationIfPresent(afterEmail.tab());
 assert.equal(emailResult.tab.url,'https://auctions.yahoo.co.jp/');assert.equal(afterEmail.emailFills(),1);assert.equal(afterEmail.nativeClicks.length,2);
 assert.equal(afterEmail.calls.filter(p=>p==='/api/plugin/manual-pin/type').length,1);
 const failed=fixture({error:true});await assert.rejects(failed.api.handleManualVerificationIfPresent(failed.tab()),/ambiguous provider/);
 assert.equal(failed.calls.includes('/api/plugin/manual-pin/type'),false);
 console.log('Native passkey extension: chooser and PIN, one reload on timeout, reuse of submitted PIN, email protection and purchase probe passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
