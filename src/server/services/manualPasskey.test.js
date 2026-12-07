const assert = require('assert/strict');
const {execFileSync} = require('child_process');
const {randomUUID} = require('crypto');
const {buildPasskeySelectionScript,selectGooglePasskey} = require('./manualPasskey');
(async()=>{
  await assert.rejects(selectGooglePasskey({platform:'linux',windowTitle:'GDAIPAI-1-test-PASSKEY'}),/Windows/);
  await assert.rejects(selectGooglePasskey({platform:'win32',windowTitle:'Chrome'}),/Invalid account/);
  const title='GDAIPAI-1-test-PASSKEY';
  const script=buildPasskeySelectionScript({windowTitle:title,previousDialogId:"test'; Write-Host bad; '",deadline:12345});
  assert.ok(script.includes("$previousDialogId='test''; Write-Host bad; '''"));
  assert.ok(script.includes('$deadline=12345'));
  assert.ok(script.includes('Is-Document $container'));
  assert.ok(script.includes('Native $heading'),'Native dialog matching must reject all web-document descendants');
  assert.ok(script.includes('GetForegroundWindow'));
  assert.ok(script.includes('yahoo\\.co\\.jp'));
  assert.match(script,/PIN.*を入力してください/);
  assert.match(script,/pinDetected=\$true/);
  assert.doesNotMatch(script,/keybd_event|\.SetFocus\(\)/,'The native probe only identifies the PIN dialog');
  const probeScript=buildPasskeySelectionScript({windowTitle:title,probeOnly:true});
  assert.match(probeScript,/\$probeOnly=\$true/);
  assert.ok(probeScript.indexOf('if($probeOnly){Finish') < probeScript.indexOf('$choice.invoke.Invoke()'));
  assert.ok(!script.includes('SendKeys'),'Selection must never type a password or PIN');
  let calls=0;
  const selected=await selectGooglePasskey({platform:'win32',windowTitle:title,execFileImpl(file,args,options,done){
    calls++;assert.equal(file,'powershell.exe');assert.equal(options.windowsHide,true);assert.equal(options.timeout,8000);
    assert.ok(args.includes('-STA'));assert.ok(args.includes('-EncodedCommand'));
    const body=Buffer.from(args.at(-1),'base64').toString('utf16le');assert.ok(body.includes(title));
    done(null,JSON.stringify({success:true,detected:true,clicked:true,dialogId:'unique'}),'');
  }});
  assert.equal(selected.clicked,true);assert.equal(calls,1);
  await assert.rejects(selectGooglePasskey({platform:'win32',windowTitle:title,execFileImpl(f,a,o,done){done(new Error('timeout'),'','native timeout');}}),/native timeout/);
  await assert.rejects(selectGooglePasskey({platform:'win32',windowTitle:title,execFileImpl(f,a,o,done){done(null,'not JSON','');}}),/Invalid Windows/);
  if(process.platform==='win32'){
    const parse="[Console]::InputEncoding=[Text.Encoding]::UTF8;$source=[Console]::In.ReadToEnd();$tokens=$null;$errors=$null;[System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)|Out-Null;if($errors.Count){$errors|ForEach-Object{Write-Output $_.Message};exit 1}";
    execFileSync('powershell.exe',['-NoProfile','-Command',parse],{input:script,encoding:'utf8',windowsHide:true,timeout:10000});
    const detector=script.slice(script.indexOf('function Name('),script.indexOf('$windows='));
    const controls=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationTypes
${detector}
$types=[System.Windows.Automation.ControlType]
$walker=[pscustomobject]@{}
$walker|Add-Member ScriptMethod GetParent {param($node) $node.Parent}
function Element($id,$label,$type,$parent){
 $node=[pscustomobject]@{Id=$id;Parent=$parent;Descendants=@();Current=[pscustomobject]@{Name=$label;ControlType=$type;IsEnabled=$true;IsOffscreen=$false}}
 $node|Add-Member ScriptMethod GetRuntimeId { $this.Id }
 $node|Add-Member ScriptMethod FindAll { $this.Descendants }
 return $node
}
$dialog=Element 1 '' $types::Window $null
$heading=Element 2 '問題が発生しました' $types::Text $dialog
$detail=Element 3 'リクエストがタイムアウトになりました' $types::Text $dialog
$close=Element 4 '閉じる' $types::Button $dialog
$dialog.Descendants=@($heading,$detail,$close)
if(-not (Is-PasskeyTimeout $heading $dialog)){throw 'Japanese timeout was missed'}
$heading.Current.Name='Something went wrong'
$detail.Current.Name='The request timed out'
$close.Current.Name='Close'
if(-not (Is-PasskeyTimeout $heading $dialog)){throw 'English timeout was missed'}
$detail.Current.Name="Your identity couldn't be verified"
if(Is-PasskeyTimeout $heading $dialog){throw 'Different error was mistaken for timeout'}
$detail.Current.Name='The request timed out'
$close.Current.IsOffscreen=$true
if(Is-PasskeyTimeout $heading $dialog){throw 'Offscreen Close was accepted'}
$close.Current.IsOffscreen=$false
$document=Element 5 '' $types::Document $dialog
$detail.Parent=$document
if(Is-PasskeyTimeout $heading $dialog){throw 'A page label was mistaken for a native timeout'}
$detail.Parent=$dialog
$heading.Parent=$document
if(Is-PasskeyTimeout $heading $dialog){throw 'A page heading was mistaken for a native timeout'}
`;
    const run="[Console]::InputEncoding=[Text.Encoding]::UTF8; & ([scriptblock]::Create([Console]::In.ReadToEnd()))";
    execFileSync('powershell.exe',['-NoProfile','-Command',run],{input:controls,encoding:'utf8',windowsHide:true,timeout:10000});
    const absent=await selectGooglePasskey({windowTitle:'GDAIPAI-999999-'+randomUUID()+'-PASSKEY'});
    assert.equal(absent.detected,false,'An unmatched account marker must not click any window');
  }
  console.log('Native passkey helper: encoded Unicode script, exact marker, no credential input, timeout/error handling, PowerShell parser and unmatched-window no-op passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
