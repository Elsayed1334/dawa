'use strict';
/* منبه دواء — منطق التطبيق. الجدولة الحقيقية بتتم أصليًا في الـ APK عبر Android Bridge،
   وعلى الويب (المعاينة) في منبه احتياطي طالما الصفحة مفتوحة. */

const LS_MEDS='dawa_meds', LS_LOG='dawa_log';
const hasNative = typeof window.Android!=='undefined' && typeof window.Android.syncAlarms==='function';

let meds=load(LS_MEDS,[]);
let log=load(LS_LOG,[]);
let editingId=null;
let webSnoozes={}; // doseId -> timestamp لغاية امتى اتأجل

function load(k,d){ try{const v=JSON.parse(localStorage.getItem(k));return v??d;}catch(e){return d;} }
function save(){ localStorage.setItem(LS_MEDS,JSON.stringify(meds)); localStorage.setItem(LS_LOG,JSON.stringify(log)); }
function uid(){ return Date.now().toString(36)+Math.random().toString(36).slice(2,6); }
function doseId(med,t){ return med.id+'@'+t; }
function todayStr(d){ d=d||new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
function fmtTime(hm){ // "07:30" -> "7:30 ص"
  let [h,m]=hm.split(':').map(Number);
  const suf=h<12?'ص':'م'; h=h%12||12;
  return h+':'+String(m).padStart(2,'0')+' '+suf;
}
function fmtDur(ms){
  if(ms<0)ms=0;
  const mins=Math.ceil(ms/60000), h=Math.floor(mins/60), m=mins%60;
  if(h&&m) return 'باقي '+h+' ساعة و'+m+' دقيقة';
  if(h) return 'باقي '+h+' ساعة';
  return 'باقي '+m+' دقيقة';
}

/* ---------- مزامنة المنبه الأصلي ---------- */
function syncNative(){
  if(!hasNative) return;
  const arr=[];
  meds.forEach(m=>m.times.forEach(t=>{
    const [h,mi]=t.split(':').map(Number);
    arr.push({id:doseId(m,t),name:m.name,note:m.note||'',hour:h,minute:mi});
  }));
  try{ window.Android.syncAlarms(JSON.stringify(arr)); }catch(e){}
}
function consumeNativeEvents(){
  if(!hasNative||typeof window.Android.consumeEvents!=='function') return;
  let ev=[];
  try{ ev=JSON.parse(window.Android.consumeEvents()||'[]'); }catch(e){}
  if(!Array.isArray(ev)||!ev.length) return;
  let changed=false;
  ev.forEach(e=>{
    const [medId,sched]=(e.id||'').split('@');
    const med=meds.find(m=>m.id===medId);
    const name=med?med.name:(e.name||'دواء');
    const note=med?(med.note||''):(e.note||'');
    const d=new Date(e.ts||Date.now());
    if(e.type==='taken'){
      const ds=todayStr(d);
      if(!log.some(l=>l.doseId===e.id&&l.date===ds&&l.status==='taken')){
        log.push({doseId:e.id,name,note,date:ds,sched:sched||'',status:'taken',ts:d.getTime()});
        changed=true;
      }
    }else if(e.type==='missed'){
      const ds=todayStr(d);
      if(!log.some(l=>l.doseId===e.id&&l.date===ds&&(l.status==='missed'||l.status==='taken'))){
        log.push({doseId:e.id,name,note,date:ds,sched:sched||'',status:'missed',ts:d.getTime()});
        changed=true;
      }
    }
  });
  if(changed){ save(); }
}

/* ---------- حالات الجرعات ---------- */
function doseStatus(med,t,dateStr){ // taken | missed | pending
  const id=doseId(med,t);
  const hit=log.find(l=>l.doseId===id&&l.date===dateStr);
  if(hit) return hit.status;
  return 'pending';
}
function markTaken(med,t,dateStr){
  const id=doseId(med,t);
  log=log.filter(l=>!(l.doseId===id&&l.date===dateStr));
  log.push({doseId:id,name:med.name,note:med.note||'',date:dateStr,sched:t,status:'taken',ts:Date.now()});
  save();
  if(hasNative&&typeof window.Android.dismiss==='function'){ try{window.Android.dismiss(id);}catch(e){} }
  render();
}
function markMissed(med,t,dateStr){
  const id=doseId(med,t);
  if(log.some(l=>l.doseId===id&&l.date===dateStr)) return;
  log.push({doseId:id,name:med.name,note:med.note||'',date:dateStr,sched:t,status:'missed',ts:Date.now()});
  save();
}

/* جرعات يوم معيّن: [{med,t,dateStr,ts,status}] */
function dosesForDay(dateStr){
  const out=[];
  meds.forEach(m=>m.times.forEach(t=>{
    const [h,mi]=t.split(':').map(Number);
    const d=new Date(); d.setHours(h,mi,0,0);
    if(dateStr!==todayStr(d)){ // بناء تاريخ اليوم المطلوب
    }
    const parts=dateStr.split('-');
    const dt=new Date(+parts[0],+parts[1]-1,+parts[2],h,mi,0);
    out.push({med:m,t,dateStr,ts:dt.getTime(),status:doseStatus(m,t,dateStr)});
  }));
  return out.sort((a,b)=>a.ts-b.ts);
}

/* تحويل الجرعات الفائتة (>60 دقيقة) لـ missed تلقائيًا */
function autoMiss(){
  const now=Date.now(), today=todayStr();
  let changed=false;
  dosesForDay(today).forEach(d=>{
    if(d.status==='pending'&&now-d.ts>60*60000){ markMissed(d.med,d.t,today); changed=true; }
  });
  return changed;
}

/* ---------- العرض ---------- */
const $=s=>document.querySelector(s);
const views={home:'#view-home',meds:'#view-meds',form:'#view-form',log:'#view-log'};
function show(v){
  Object.entries(views).forEach(([k,sel])=>{$(sel).hidden=k!==v;});
  document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('active',b.dataset.view===v));
  if(v==='log')renderLog();
  if(v==='meds')renderMeds();
  if(v==='home')renderHome();
}

function renderHome(){
  const now=Date.now(), today=todayStr();
  const doses=dosesForDay(today);
  // الجرعة الجاية أو المتأخرة
  const late=doses.filter(d=>d.status==='pending'&&d.ts<=now).sort((a,b)=>a.ts-b.ts)[0];
  const next=doses.filter(d=>d.status==='pending'&&d.ts>now).sort((a,b)=>a.ts-b.ts)[0];
  const card=$('#nextDoseCard');
  if(late){
    card.className='next-card next-late';
    card.innerHTML=
      '<div class="next-med">'+esc(late.med.name)+'</div>'+
      (late.med.note?'<div class="next-note">'+esc(late.med.note)+'</div>':'')+
      '<div class="next-time">'+fmtTime(late.t)+'</div>'+
      '<div class="next-count">ميعاد الجرعة دي فات — خدها حالًا</div>'+
      '<button class="big-btn primary" data-taken="'+late.med.id+'|'+late.t+'">أخذت الدواء ✓</button>';
  }else if(next){
    card.className='next-card';
    card.innerHTML=
      '<div style="font-size:1.05rem;color:#5b7672">الجرعة الجاية</div>'+
      '<div class="next-med">'+esc(next.med.name)+'</div>'+
      (next.med.note?'<div class="next-note">'+esc(next.med.note)+'</div>':'')+
      '<div class="next-time">'+fmtTime(next.t)+'</div>'+
      '<div class="next-count" id="countLine">'+fmtDur(next.ts-now)+'</div>'+
      '<button class="big-btn primary" data-taken="'+next.med.id+'|'+next.t+'">أخذت الدواء ✓</button>';
    card.dataset.nextTs=next.ts;
  }else{
    card.className='next-card empty';
    const any=meds.length>0;
    card.innerHTML='<div style="font-size:2.6rem">'+(any?'🌙':'💊')+'</div>'+
      '<div style="font-size:1.25rem;font-weight:700;margin-top:8px">'+
      (any?'مفيش جرعات تانية النهاردة — صحة وهنا!':'ضيف دواءك الأول من تبويب «أدويتي»')+'</div>';
  }
  // قائمة النهاردة
  const list=$('#todayList');
  if(!doses.length){
    list.innerHTML='<div class="empty-log">لسه مفيش أدوية متسجلة</div>';
  }else{
    list.innerHTML=doses.map(d=>{
      const st=d.status==='taken'?'✅':(d.status==='missed'?'⚠️':'🕐');
      const cls=d.status==='taken'?'taken':(d.status==='missed'?'missed':'');
      return '<div class="dose-item '+cls+'">'+
        '<div class="dose-time">'+fmtTime(d.t)+'</div>'+
        '<div class="dose-info"><div class="dose-med">'+esc(d.med.name)+'</div>'+
        (d.med.note?'<div class="dose-note">'+esc(d.med.note)+'</div>':'')+'</div>'+
        '<div class="dose-state">'+st+'</div></div>';
    }).join('');
  }
}

function renderMeds(){
  const el=$('#medsList');
  if(!meds.length){
    el.innerHTML='<div class="empty-log">مفيش أدوية لسه.<br>دوس «ضيف دواء جديد» وسجّل أول دواء.</div>';
    return;
  }
  el.innerHTML=meds.map(m=>
    '<div class="med-card">'+
      '<div class="med-name">'+esc(m.name)+'</div>'+
      (m.note?'<div class="med-note">'+esc(m.note)+'</div>':'')+
      '<div class="med-times">'+m.times.map(t=>'<span class="med-time-chip">'+fmtTime(t)+'</span>').join('')+'</div>'+
      '<div class="med-actions">'+
        '<button class="mid-btn" data-edit="'+m.id+'">تعديل</button>'+
        '<button class="mid-btn del" data-del="'+m.id+'">حذف</button>'+
      '</div>'+
    '</div>'
  ).join('');
}

function renderLog(){
  const el=$('#logList');
  const days=[];
  for(let i=0;i<7;i++){ const d=new Date(); d.setDate(d.getDate()-i); days.push(todayStr(d)); }
  const dayName=ds=>{
    const d=new Date(ds+'T12:00:00');
    const wd=d.toLocaleDateString('ar-EG',{weekday:'long'});
    const lbl=(ds===todayStr())?'النهاردة':(ds===todayStr(new Date(Date.now()-86400000))?'إمبارح':wd);
    return lbl+' '+d.getDate()+'/'+ (d.getMonth()+1);
  };
  let html='', any=false;
  days.forEach(ds=>{
    const entries=dosesForDay(ds).filter(d=>d.status!=='pending');
    if(!entries.length) return;
    any=true;
    html+='<div class="log-day"><div class="log-day-title">'+dayName(ds)+'</div>'+
      entries.map(d=>'<div class="log-entry '+(d.status==='missed'?'missed':'')+'">'+
        '<span class="st">'+(d.status==='taken'?'✅':'⚠️')+'</span>'+
        '<span class="tm">'+fmtTime(d.t)+'</span>'+
        '<span>'+esc(d.med.name)+'</span></div>').join('')+'</div>';
  });
  el.innerHTML=any?html:'<div class="empty-log">لسه مفيش جرعات متسجلة في آخر ٧ أيام</div>';
}

function esc(s){ return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

/* ---------- فورم الإضافة/التعديل ---------- */
let formTimes=[];
function openForm(med){
  editingId=med?med.id:null;
  $('#formTitle').textContent=med?'تعديل دواء':'دواء جديد';
  $('#fName').value=med?med.name:'';
  $('#fNote').value=med?(med.note||''):'';
  formTimes=med?[...med.times]:['08:00'];
  renderTimes();
  show('form');
}
function renderTimes(){
  formTimes.sort();
  $('#timesWrap').innerHTML=formTimes.map((t,i)=>
    '<div class="time-row"><input type="time" value="'+t+'" data-ti="'+i+'">'+
    (formTimes.length>1?'<button class="del-time" data-dti="'+i+'">✕</button>':'')+'</div>'
  ).join('');
}
function saveMed(){
  const name=$('#fName').value.trim();
  if(!name){ alert('اكتب اسم الدواء الأول'); return; }
  const note=$('#fNote').value.trim();
  const times=[...new Set(formTimes)].filter(Boolean).sort();
  if(!times.length){ alert('ضيف ميعاد واحد على الأقل'); return; }
  if(editingId){
    const m=meds.find(x=>x.id===editingId);
    if(m){ m.name=name; m.note=note; m.times=times; }
  }else{
    meds.push({id:uid(),name,note,times});
  }
  save(); syncNative();
  editingId=null;
  show('meds');
}

/* ---------- منبه الويب الاحتياطي ---------- */
let lastFired='';
function webAlarmTick(){
  if(hasNative) return;
  const now=Date.now(), today=todayStr();
  dosesForDay(today).forEach(d=>{
    if(d.status!=='pending') return;
    const snz=webSnoozes[doseId(d.med,d.t)];
    const due=snz?now>=snz:(now-d.ts>=0&&now-d.ts<300000);
    const key=doseId(d.med,d.t)+'|'+today;
    if(due&&lastFired!==key&&!snz){
      lastFired=key;
      showWebAlarm(d.med,d.t);
    }
  });
}
function showWebAlarm(med,t){
  $('#webAlarmMed').textContent=med.name;
  $('#webAlarmNote').textContent=(med.note?med.note+' — ':'')+'الميعاد: '+fmtTime(t);
  $('#webAlarm').hidden=false;
  webBeep();
}
let audioCtx=null;
function webBeep(){
  try{
    audioCtx=audioCtx||new (window.AudioContext||window.webkitAudioContext)();
    let n=0;
    const iv=setInterval(()=>{
      const o=audioCtx.createOscillator(),g=audioCtx.createGain();
      o.type='sine';o.frequency.value=880;
      g.gain.setValueAtTime(0.001,audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.4,audioCtx.currentTime+0.05);
      g.gain.exponentialRampToValueAtTime(0.001,audioCtx.currentTime+0.5);
      o.connect(g);g.connect(audioCtx.destination);
      o.start();o.stop(audioCtx.currentTime+0.55);
      if(++n>=8)clearInterval(iv);
    },600);
  }catch(e){}
}

/* ---------- ربط الأحداث ---------- */
document.querySelectorAll('.tab').forEach(b=>b.addEventListener('click',()=>show(b.dataset.view)));
$('#addMedBtn').addEventListener('click',()=>openForm(null));
$('#cancelFormBtn').addEventListener('click',()=>show('meds'));
$('#saveMedBtn').addEventListener('click',saveMed);
$('#addTimeBtn').addEventListener('click',()=>{
  document.querySelectorAll('#timesWrap input[type=time]').forEach((inp,i)=>formTimes[i]=inp.value);
  formTimes.push('20:00'); renderTimes();
});
$('#timesWrap').addEventListener('change',e=>{
  const i=e.target.dataset&&e.target.dataset.ti;
  if(i!==undefined) formTimes[+i]=e.target.value;
});
$('#timesWrap').addEventListener('click',e=>{
  const i=e.target.dataset&&e.target.dataset.dti;
  if(i!==undefined){
    document.querySelectorAll('#timesWrap input[type=time]').forEach((inp,j)=>formTimes[j]=inp.value);
    formTimes.splice(+i,1); renderTimes();
  }
});
$('#medsList').addEventListener('click',e=>{
  const ed=e.target.dataset&&e.target.dataset.edit, dl=e.target.dataset&&e.target.dataset.del;
  if(ed){ const m=meds.find(x=>x.id===ed); if(m)openForm(m); }
  if(dl){
    const m=meds.find(x=>x.id===dl);
    if(m&&confirm('تحذف «'+m.name+'» ومواعيده؟')){
      meds=meds.filter(x=>x.id!==dl);
      save(); syncNative(); renderMeds();
    }
  }
});
$('#nextDoseCard').addEventListener('click',e=>{
  const dt=e.target.dataset&&e.target.dataset.taken;
  if(dt){
    const [id,t]=dt.split('|');
    const m=meds.find(x=>x.id===id);
    if(m) markTaken(m,t,todayStr());
  }
});
$('#webTakenBtn').addEventListener('click',()=>{
  const key=lastFired.split('|')[0];
  const [medId,t]=key.split('@');
  const m=meds.find(x=>x.id===medId);
  if(m) markTaken(m,t,todayStr());
  $('#webAlarm').hidden=true;
});
$('#webLaterBtn').addEventListener('click',()=>{
  const key=lastFired.split('|')[0];
  webSnoozes[key]=Date.now()+10*60000;
  $('#webAlarm').hidden=true;
});

/* ---------- تشغيل ---------- */
function tick(){
  consumeNativeEvents();
  if(autoMiss()) save();
  webAlarmTick();
  // تحديث العد التنازلي
  const cl=$('#countLine');
  if(cl&&$('#nextDoseCard').dataset.nextTs){
    const left=+$('#nextDoseCard').dataset.nextTs-Date.now();
    if(left<=0) renderHome(); else cl.textContent=fmtDur(left);
  }
}
$('#todayLine').textContent=new Date().toLocaleDateString('ar-EG',{weekday:'long',day:'numeric',month:'long'});
if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
consumeNativeEvents();
syncNative();
renderHome();
setInterval(tick,20000);
setInterval(()=>{ if(!$('#view-home').hidden) renderHome(); },60000);
