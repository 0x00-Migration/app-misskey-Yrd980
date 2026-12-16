param(
  [switch]$ResetData,
  [string]$Session = 'vm'
)

# Local end-to-end regression for the installed Misskey app in the running
# 1209 VM session. Does not run in CI. Requires: Dopame OS VM running, tester
# logged in, the built package installed under ~/.local/share/acde/packages/misskey.
# Test data is generated in the guest temp/shared folders, never committed.

$ErrorActionPreference = 'Continue'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom
$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("dopame-mk-reg-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $tmpDir | Out-Null
$script:Failures = 0
$script:Passed = 0

function Clean([string]$s) { return ($s -replace "`e\[[0-9;]*m", '') }

function Step([string]$m) { Write-Host "[reg] $m" }

function Check([bool]$ok, [string]$msg) {
  if ($ok) { $script:Passed++; Write-Host "[PASS] $msg" -ForegroundColor Green }
  else { $script:Failures++; Write-Host "[FAIL] $msg" -ForegroundColor Red }
}

function Invoke-Acdev {
  param([string[]]$A, [string]$StdinFile = $null)
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    if ($StdinFile) { $out = Get-Content -Raw -Encoding UTF8 $StdinFile | & acdev @A 2>&1 | Out-String }
    else { $out = & acdev @A 2>&1 | Out-String }
    return (Clean $out)
  } finally { $ErrorActionPreference = $old }
}

function Eval-App([string]$web, [string]$js) {
  $f = Join-Path $tmpDir 'eval.js'
  Set-Content -Path $f -Value $js -Encoding UTF8
  $out = Invoke-Acdev -A @('eval','--session',$Session,$web,'-') -StdinFile $f
  $lines = $out -split "`r?`n" | Where-Object { $_ -match '\S' }
  $last = ($lines | Select-Object -Last 1)
  if (-not $last -or $last -match '^acdev:') { return $null }
  try { return ($last | ConvertFrom-Json) } catch { return $last }
}

function Action-App([string]$app, [string]$name, [string]$json) {
  $f = Join-Path $tmpDir 'action.json'
  Set-Content -Path $f -Value $json -Encoding UTF8
  $out = Invoke-Acdev -A @('action','--session',$Session,$app,$name,'-') -StdinFile $f
  $lines = $out -split "`r?`n"
  $start = -1
  for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i].Trim() -eq '{') { $start = $i; break } }
  if ($start -lt 0) { return [pscustomobject]@{ raw = $out } }
  $jsonText = ($lines[$start..($lines.Count - 1)] -join "`n")
  try { return ($jsonText | ConvertFrom-Json) } catch { return [pscustomobject]@{ raw = $out } }
}

function Guest-Script([string]$content) {
  $f = Join-Path $tmpDir 'guest.sh'
  Set-Content -Path $f -Value $content -Encoding UTF8
  Invoke-Acdev -A @('vm','push',$f,'/tmp/reg-guest.sh') | Out-Null
  return Invoke-Acdev -A @('vm','run','--','sh','/tmp/reg-guest.sh')
}

function Get-WebsLines { return ((Invoke-Acdev -A @('webs','--session',$Session)) -split "`r?`n") }
function Get-WindowId([string]$app) {
  $pattern = if ($app -match '#') { "^\s*" + [regex]::Escape($app) + "\s+app\s+" } else { "^\s*" + [regex]::Escape($app) + "#\d+\s+app\s+" }
  $lines = Get-WebsLines | Where-Object { $_ -match $pattern }
  if (-not $lines) { return $null }
  $parts = ($lines | Select-Object -Last 1).Trim() -split '\s+'
  if ($parts.Count -ge 4) { return $parts[3] }
  return $null
}

function Get-Inspect([string]$winId) {
  return ((Invoke-Acdev -A @('inspect','--session',$Session,'--window',"w$winId",'--all','--offscreen')) -split "`r?`n")
}

function Find-Ref([string]$winId, [string]$nameRegex, [string]$kind = '') {
  $lines = Get-Inspect $winId
  foreach ($line in $lines) {
    if ($line -notmatch ("\[w" + [regex]::Escape($winId) + "\.\d+\]")) { continue }
    if ($kind -and $line -notmatch ("^\s*-\s*" + [regex]::Escape($kind))) { continue }
    if ($line -match $nameRegex) {
      $m = [regex]::Match($line, "\[(w" + [regex]::Escape($winId) + "\.\d+)\]")
      if ($m.Success) { return $m.Groups[1].Value }
    }
  }
  return $null
}

function Query-Ref([string]$winId, [string]$selector, [string]$nameRegex) {
  $out = Invoke-Acdev -A @('query',$selector,'--session',$Session,'--window',"w$winId")
  foreach ($line in ($out -split "`r?`n")) {
    if ($line -notmatch ("\[w" + [regex]::Escape($winId) + "\.\d+\]")) { continue }
    if ($line -match $nameRegex) {
      $m = [regex]::Match($line, "\[(w" + [regex]::Escape($winId) + "\.\d+)\]")
      if ($m.Success) { return $m.Groups[1].Value }
    }
  }
  return $null
}

function Act-Ref([string]$ref, [string]$action, [string]$arg = '') {
  if ($arg -ne '') { return Invoke-Acdev -A @('act','--session',$Session,$ref,$action,$arg) }
  return Invoke-Acdev -A @('act','--session',$Session,$ref,$action)
}

function Wait-Until([scriptblock]$probe, [int]$timeoutSec = 30, [int]$intervalMs = 500) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  while ((Get-Date) -lt $deadline) {
    try { if (& $probe) { return $true } } catch {}
    Start-Sleep -Milliseconds $intervalMs
  }
  return $false
}

function Dismiss-MisskeyDialogs([string]$winId) {
  for ($i = 0; $i -lt 3; $i++) {
    $ref = Query-Ref $winId 'button' '一会再说'
    if ($ref) {
      Act-Ref $ref 'click' | Out-Null
      Start-Sleep -Milliseconds 500
      $ok = Query-Ref $winId 'button' '^.*button "OK"'
      if ($ok) { Act-Ref $ok 'click' | Out-Null; Start-Sleep -Milliseconds 500 }
      continue
    }
    break
  }
}

function Assert-ErrorsClean([string]$label) {
  $failed = Invoke-Acdev -A @('network','--session',$Session,'--failed')
  $errors = Invoke-Acdev -A @('console','--session',$Session,'--level','errors')
  Check ($failed -match 'no requests') "${label}: no failed network requests"
  Check ($errors -match 'no console entries') "${label}: no console errors"
}

try {
  if ($ResetData) {
    Step 'closing Misskey windows and resetting Misskey data'
    $existing = Get-WebsLines | Where-Object { $_ -match '^\s*misskey#\d+\s+app\s+' }
    foreach ($line in $existing) {
      $parts = $line.Trim() -split '\s+'
      if ($parts.Count -ge 4) { Act-Ref ("w" + $parts[3]) 'close' | Out-Null }
    }
    Start-Sleep -Seconds 2
    Guest-Script @'
#!/bin/sh
set -e
pkill -f "/packages/misskey/backend" 2>/dev/null || true
sleep 1
rm -rf /home/tester/.local/share/acde/storage/app-misskey
'@ | Out-Null
    Start-Sleep -Seconds 1
  }

  Step 'opening Misskey and waiting for the app page'
  $t0 = Get-Date
  Invoke-Acdev -A @('open','misskey','--session',$Session) | Out-Null
  $ready = Wait-Until {
    $id = Get-WindowId 'misskey'
    if (-not $id) { return $false }
    $p = Eval-App 'misskey#1' 'JSON.stringify({p:location.pathname,t:document.title,txt:document.body?document.body.innerText.slice(0,120):""})'
    if (-not $p) { return $false }
    $o = $p | ConvertFrom-Json
    return ($o.t -match '时间线' -or $o.txt -match '初始化密码')
  } 45 500
  Check $ready 'Misskey reached setup or timeline page'

  $winId = Get-WindowId 'misskey'
  $state = Eval-App 'misskey#1' 'JSON.stringify({p:location.pathname,t:document.title,txt:document.body?document.body.innerText.slice(0,200):""})' | ConvertFrom-Json
  if ($state.txt -match '初始化密码') {
    Step 'first-run setup through the real UI'
    $uRef = Find-Ref $winId 'textbox "用户名"'
    $pRef = Find-Ref $winId 'textbox "密码"'
    $nextRef = Find-Ref $winId 'button "下一个"'
    Check ([bool]($uRef -and $pRef -and $nextRef)) 'setup form controls are named and found'
    Act-Ref $uRef 'type' 'admin' | Out-Null
    Act-Ref $pRef 'type' 'DopameAdmin1210!' | Out-Null
    Act-Ref $nextRef 'click' | Out-Null
    $created = Wait-Until { $r = Find-Ref (Get-WindowId 'misskey') '管理员账号已创建'; [bool]$r } 10
    Check $created 'admin account created'
    $next2 = Find-Ref (Get-WindowId 'misskey') 'button "下一个"'
    Act-Ref $next2 'click' | Out-Null
    $skip = Wait-Until { $r = Query-Ref (Get-WindowId 'misskey') 'button' '跳过设置'; [bool]$r } 10
    Check $skip 'server wizard opened'
    Act-Ref (Query-Ref (Get-WindowId 'misskey') 'button' '跳过设置') 'click' | Out-Null
    $done = Wait-Until { $r = Query-Ref (Get-WindowId 'misskey') 'button' '^.*button "开始"'; [bool]$r } 10
    Check $done 'setup finished page opened'
    Act-Ref (Query-Ref (Get-WindowId 'misskey') 'button' '^.*button "开始"') 'click' | Out-Null
    $timeline = Wait-Until {
      $id = Get-WindowId 'misskey'
      if (-not $id) { return $false }
      $p = Eval-App 'misskey#1' 'document.title'
      return ($p -match '时间线')
    } 30
    Check $timeline 'setup completes into timeline'
    $winId = Get-WindowId 'misskey'
    Dismiss-MisskeyDialogs $winId
  } else {
    $winId = Get-WindowId 'misskey'
    Dismiss-MisskeyDialogs $winId
  }
  $elapsed = [int]((Get-Date) - $t0).TotalSeconds
  Step ("startup to ready took about {0}s" -f $elapsed)
  Assert-ErrorsClean 'startup'

  Step 'semantic controls audit on timeline'
  $auditJs = 'JSON.stringify((()=>{const els=[...document.querySelectorAll("button,a[href],input,select,textarea,[role=button]")].filter(e=>e.offsetParent!==null);const name=e=>((e.getAttribute("aria-label")||"").trim()||(e.getAttribute("title")||"").trim()||(e.innerText||"").trim().slice(0,60)||(e.value||"").trim()||(e.getAttribute("placeholder")||"").trim());return {count:els.length,unnamed:els.filter(e=>!name(e)).length,fallback:els.filter(e=>name(e)==="输入框").length};})())'
  $audit = Eval-App 'misskey#1' $auditJs | ConvertFrom-Json
  Check ($audit.unnamed -eq 0 -and $audit.fallback -eq 0) ("timeline controls all named ({0} visible, 0 unnamed)" -f $audit.count)

  Step 'creating fixture user bob (admin API)'
  $bobJs = @'
(async()=>{const a=JSON.parse(localStorage.getItem("account")||"{}");const H={"Content-Type":"application/json",Authorization:"Bearer "+a.token};const chk=await fetch("/api/users/show",{method:"POST",headers:H,body:JSON.stringify({username:"bob"})});if(chk.ok)return JSON.stringify({exists:true});const invR=await fetch("/api/admin/invite/create",{method:"POST",headers:H,body:"{}"});const inv=await invR.json();const code=(Array.isArray(inv)?inv[0]:inv).code;const su=await fetch("/api/signup",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:"bob",password:"BobPass1210!",invitationCode:code})});return JSON.stringify({exists:false,invite:invR.status,signup:su.status});})()
'@
  $bobOut = Eval-App 'misskey#1' $bobJs | ConvertFrom-Json
  Check ($bobOut.exists -or $bobOut.signup -eq 200) 'fixture user bob is available'

  Step 'actions: create_note / reply_note / react_note / follow_user / get_timeline'
  $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $noteText = "Regression note $stamp"
  $cn = Action-App 'misskey' 'create_note' (@{ text = $noteText; visibility = 'public' } | ConvertTo-Json -Compress)
  Check ($cn.ok -and $cn.output.id) "create_note ok ($($cn.output.id))"
  $noteId = $cn.output.id
  Start-Sleep -Seconds 2
  $visible = Eval-App 'misskey#1' ("document.body.innerText.includes(" + (ConvertTo-Json $noteText) + ")")
  Check ($visible -eq $true) 'created note appears in timeline UI'
  $rn = Action-App 'misskey' 'reply_note' (@{ noteId = $noteId; text = "Regression reply $stamp" } | ConvertTo-Json -Compress)
  Check ($rn.ok -and $rn.output.replyId -eq $noteId) 'reply_note ok and replyId points to parent'
  $rc = Action-App 'misskey' 'react_note' (@{ noteId = $noteId; reaction = '🎉' } | ConvertTo-Json -Compress)
  Check ($rc.ok -and $rc.output.reaction -eq '🎉') 'react_note ok'
  $unfollowJs = @'
(async()=>{const a=JSON.parse(localStorage.getItem("account")||"{}");const H={"Content-Type":"application/json",Authorization:"Bearer "+a.token};const u=await fetch("/api/users/show",{method:"POST",headers:H,body:JSON.stringify({username:"bob"})}).then(r=>r.json());if(u&&u.id){await fetch("/api/following/delete",{method:"POST",headers:H,body:JSON.stringify({userId:u.id})}).catch(()=>{});}return "ok";})()
'@
  Eval-App 'misskey#1' $unfollowJs | Out-Null
  $fu = Action-App 'misskey' 'follow_user' '{"username":"bob"}'
  Check ($fu.ok -and $fu.output.username -eq 'bob') 'follow_user ok'
  $tl = Action-App 'misskey' 'get_timeline' '{"limit":10}'
  $tlHas = $tl.ok -and ($tl.output.notes | Where-Object { $_.id -eq $noteId })
  Check ([bool]$tlHas) 'get_timeline returns the created note'
  $ow = Action-App 'misskey' 'open_window' '{}'
  Check ($ow.ok -and $ow.output.opened) 'open_window ok'
  $second = Wait-Until { [bool](Get-WindowId 'misskey#2') } 15
  Check $second 'second Misskey window opened'
  if ($second) {
    $w2 = Get-WindowId 'misskey#2'
    $win2 = Wait-Until { $r = Eval-App 'misskey#2' 'document.title'; return ($r -match '时间线') } 20
    Check $win2 'second window reached timeline'
    Dismiss-MisskeyDialogs $w2
    $rt = Wait-Until { $r = Eval-App 'misskey#2' ("document.body.innerText.includes(" + (ConvertTo-Json $noteText) + ")"); return ($r -eq $true) } 10
    Check $rt 'second window shows the note via realtime stream'
    $audit2 = Eval-App 'misskey#2' $auditJs | ConvertFrom-Json
    Check ($audit2.unnamed -eq 0 -and $audit2.fallback -eq 0) 'second window controls all named'
  }

  Step 'actions: invalid arguments return error codes'
  $b1 = Action-App 'misskey' 'create_note' '{}'
  Check ($b1.error.code -eq 'invalid_text') 'create_note {} -> invalid_text'
  $b2 = Action-App 'misskey' 'create_note' '{"text":"x","visibility":"bogus"}'
  Check ($b2.error.code -eq 'invalid_visibility') 'create_note bad visibility -> invalid_visibility'
  $b3 = Action-App 'misskey' 'reply_note' '{"text":"x"}'
  Check ($b3.error.code -eq 'invalid_note_id') 'reply_note missing noteId -> invalid_note_id'
  $b4 = Action-App 'misskey' 'react_note' (@{ noteId = $noteId; reaction = '' } | ConvertTo-Json -Compress)
  Check ($b4.error.code -eq 'invalid_reaction') 'react_note empty reaction -> invalid_reaction'
  $b5 = Action-App 'misskey' 'follow_user' '{"username":"bad name"}'
  Check ($b5.error.code -eq 'invalid_username') 'follow_user bad username -> invalid_username'
  $b6 = Action-App 'misskey' 'get_timeline' '{"limit":0}'
  Check ($b6.error.code -eq 'invalid_limit') 'get_timeline bad limit -> invalid_limit'

  Step 'semantic audit on admin overview and users page'
  $winId = Get-WindowId 'misskey#1'
  $adminRef = Query-Ref $winId "a[href='/admin']" 'a'
  Check ([bool]$adminRef) 'control panel link is found by semantic query'
  if ($adminRef) {
    Act-Ref $adminRef 'click' | Out-Null
    $okAdmin = Wait-Until { $r = Eval-App 'misskey#1' 'location.pathname'; return ($r -match '/admin') } 10
    Check $okAdmin 'navigated to admin overview'
    Start-Sleep -Seconds 3
    $chartJs = 'JSON.stringify([...document.querySelectorAll("canvas")].filter(c=>c.getAttribute("aria-label")).map(c=>c.getAttribute("aria-label")))'
    $charts = Eval-App 'misskey#1' $chartJs | ConvertFrom-Json
    $hasHeatmap = ($charts | Where-Object { $_ -match '热力图' }).Count -gt 0
    $hasActive = ($charts | Where-Object { $_ -match '活跃用户' }).Count -gt 0
    Check ($hasHeatmap -and $hasActive) 'admin overview canvas labels carry readable chart data'
    $winId = Get-WindowId 'misskey#1'
    $usersRef = Query-Ref $winId "a[href='/admin/users']" 'a'
    Check ([bool]$usersRef) 'admin users link is found'
    if ($usersRef) {
      Act-Ref $usersRef 'click' | Out-Null
      $okUsers = Wait-Until { $r = Eval-App 'misskey#1' 'location.pathname'; return ($r -match '/admin/users') } 10
      Check $okUsers 'navigated to admin users'
      Start-Sleep -Seconds 1
      $buttonLabels = Eval-App 'misskey#1' 'JSON.stringify([...document.querySelectorAll("button")].filter(b=>b.parentElement&&b.parentElement.querySelectorAll(":scope > button").length===3).map(b=>b.getAttribute("aria-label")))' | ConvertFrom-Json
      Check (($buttonLabels -contains '添加用户') -and ($buttonLabels -notcontains '添加回应')) 'admin users action buttons use contextual names'
    }
    $winId = Get-WindowId 'misskey#1'
    $tlRef = Query-Ref $winId "a[href='/']" 'a'
    if ($tlRef) { Act-Ref $tlRef 'click' | Out-Null; Start-Sleep -Seconds 1 }
  }

  Step 'persistence: close all windows, reopen, verify note and login'
  $lines = Get-WebsLines | Where-Object { $_ -match '^\s*misskey#\d+\s+app\s+' }
  foreach ($line in $lines) {
    $parts = $line.Trim() -split '\s+'
    if ($parts.Count -ge 4) { Act-Ref ("w" + $parts[3]) 'close' | Out-Null }
  }
  Start-Sleep -Seconds 3
  Check (-not (Get-WindowId 'misskey')) 'all Misskey windows closed'
  Invoke-Acdev -A @('open','misskey','--session',$Session) | Out-Null
  $reopened = Wait-Until {
    $p = Eval-App 'misskey#1' 'JSON.stringify({t:document.title,txt:document.body?document.body.innerText.slice(0,120):""})'
    if (-not $p) { return $false }
    $o = $p | ConvertFrom-Json
    return ($o.t -match '时间线')
  } 30
  Check $reopened 'reopened window reaches timeline with persisted login'
  Dismiss-MisskeyDialogs (Get-WindowId 'misskey')
  $tl2 = Action-App 'misskey' 'get_timeline' '{"limit":20}'
  $stillThere = $tl2.ok -and ($tl2.output.notes | Where-Object { $_.id -eq $noteId })
  Check ([bool]$stillThere) 'note still present after closing and reopening'
  Assert-ErrorsClean 'after reopen'
} catch {
  $script:Failures++
  Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
}

Write-Host ""
Write-Host ("Regression finished: {0} passed, {1} failed" -f $script:Passed, $script:Failures)
Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
if ($script:Failures -gt 0) { exit 1 }
